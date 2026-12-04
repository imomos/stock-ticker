# Ticker

A standalone live stock-market ticker with a black Bloomberg-style screen (yellow labels, green up, red down). It is its own app. It is **not** connected to Link, mOmO, or any user account.

## Run locally

Needs Node 18 or newer. No install step is required (no npm dependencies).

```bash
cd stock-ticker
npm start
```

Then open http://localhost:8787

To use another port:

```bash
PORT=3000 npm start
```

## Deploy later (not done here)

`render.yaml` is set up for Render’s free web-service plan. Start command is `npm start`. Render must set `PORT` (it does this automatically). This project was built locally only and has not been deployed or published.

## Use it

- A scrolling tape runs across the top. The table is the watchlist.
- Default symbols: SPY, QQQ, DIA, TSLA, NVDA, AAPL, MSFT, AMZN, META, GOOGL, ASTS, BTC-USD, CL=F (WTI crude), and ^TNX (10-year yield).
- Add a symbol in the box and press ADD. Remove one with ×. The list is saved in this browser only (`localStorage`). RESET restores the defaults.
- Tap a symbol for an intraday chart and basic stats. Pre-market / after-hours stretches of the Nasdaq-sourced charts are drawn in a dimmer yellow.
- **After-hours / pre-market (AH / PRE):** when CNBC reports the symbol in a pre- or post-market session, the table, the tape, and the chart sheet show the regular-session close and change first, then the extended-hours price and change tagged `AH` or `PRE` with its timestamp (PT). Crypto, crude, and the 10-year yield have no pre/post session and show no AH line.
- **Options practice ticket (TRADE button, or TRADE OPTIONS in a symbol's sheet):** a paper-only order ticket modeled on a brokerage ticket: strategy, action (buy/sell to open/close, plus "Close your positions"), quantity, real expiration and strike dropdowns, call/put toggle, bid/mid/ask chips that fill the price, order types (market, limit, stop loss, stop limit, trailing stop, trailing stop limit), time in force, estimated value/proceeds, Save and Preview (with max loss and breakeven). Confirming records a **paper** position in this browser's `localStorage` (start: $10,000). Nothing is sent to any broker; there is no brokerage connection.
- **Text size:** Prices are about 25% larger than the first typography pass, and symbols and the tape are about 15% larger. Gray labels (company name, H/L/VOL, source line) were bumped so they stay readable on an iPhone. A− / A+ in the header adjust a scale saved in this browser (`ticker-text-scale`). The default (1) is the new larger size.
- **YOUR POSITIONS (POSITIONS button):** a hand-tracked list of *real* (not practice) option positions, stored only in this browser (`ticker-positions-v1`). Nothing is prefilled — you add a contract with the form, or upload a Positions screenshot (the same on-device reader as the Trade ticket). From a screenshot such as 7 × SPY Jan 15 2027 $735 Put, average cost is taken from “Average cost” (not the last mark). Each row shows contracts, average cost, a conservative delayed mark (**bid** for long positions, **ask** for shorts — mid and bid/ask are shown underneath), total value (qty × mark × 100), and gain/loss in dollars and percent, in green or red. If a bid (or ask, for a short) is missing, the mark falls back to last and says so. The app's option quotes are delayed about 15 minutes and can differ from a broker's live mark, which may be lower than the bid. A portfolio total sits at the bottom. You can edit or remove a row. These are tracked by hand and are **not** synced to a brokerage.
- **PRICE ALERTS (ALERTS button):** set an alert on a stock or an option contract (price above/below, or a percent move from a reference price, defaulting to the current price when you can see one). Alerts are saved in this browser (`ticker-alerts-v1`). **Alerts only work while the app is open.** There is no push server; they are checked when quotes refresh in this tab. When one hits you get an in-page banner, plus vibration or a short sound if the browser allows it, and a browser Notification only if you have granted permission — still only while the tab is open. The alert re-arms after the condition clears.
- The US equities session label (OPEN, PRE-MARKET, AFTER HOURS, CLOSED) is computed in Pacific Time, including weekends and the listed US market holidays.

### Install as a home-screen app

- **iPhone Safari:** Share → Add to Home Screen.
- **Mac Safari / Chrome:** Add to Dock or Install page as app, if the browser offers it.

## Data

Quotes are proxied through this app’s tiny Node server so the browser never talks to the data vendors directly. There are no API keys.

1. **CNBC public quote service** (primary). Used for all default symbols, including Bitcoin (`BTC.CM=`), front-month WTI (`@CL.1`), and the 10-year yield (`US10Y`). Many of those quotes are marked live while US regular hours are in session; WTI has been marked delayed. Each row shows **LIVE** or **DELAYED** plus the source timestamp converted to PT. No number is invented: if a quote fails, the row says **unavailable**.
2. **Nasdaq delayed/real-time quote + intraday chart** (fallback quotes for listed stocks and ETFs; primary chart source for those names).
3. **CoinGecko** (intraday chart for BTC-USD and ETH-USD).
4. **Yahoo Finance chart/quote endpoints** (last-resort fallback, the same style of URL the options-practice app on this box used). Yahoo may rate-limit; when it does, the app still serves CNBC/Nasdaq/CoinGecko data and will not fill in fake prices.

Refresh is every 5 seconds while the tab is visible (30 seconds if the tab is hidden). The server caches quotes for about 4 seconds.

### Options data and practice-fill rules

- Option chains come from Nasdaq's public option-chain endpoint (composite quotes), proxied by `/api/options/expirations` and `/api/options/chain`. It publishes no quote timestamp, so quotes are labeled **DELAYED** with the time this server fetched them (PT). When the market is closed they are the last published bid/ask. If a bid, ask, or whole chain is missing, the ticket says **unavailable**; no numbers are made up.
- Practice fills are simulated: market orders fill at the ask (buy) or bid (sell); a limit order fills at your limit if it is inside the bid–ask range or better, otherwise it is saved as a working practice order that is **not** auto-filled. Stop and trailing orders are saved but never auto-trigger. No fees or commissions; short positions reserve strike x 100 x contracts as collateral.
- Symbols with no listed options (BTC-USD, CL=F, ^TNX) show **unavailable** in the ticket.

### Upload screenshot

The Trade ticket has an **Upload screenshot** button. You pick a photo of a brokerage option ticket or positions screen (for example `SPY JAN 15 2027 $735 PUT`, `Option · Buy · 13 · Jan 15, 2027 $735 Put`, or an OCC-style symbol such as `-SPY270115P735`). The image is read **in the browser** with Tesseract.js (loaded only when you use the button, from a public CDN). The screenshot is **not** uploaded to this app's server.

A “Here's what I read” panel then shows the parsed fields so you can edit them and tap **Apply to practice ticket**, or **Add … to Your Positions** in one tap when quantity and average cost were read. If a labeled limit/order price is present it is offered as the price; other dollar amounts (last/mark, average cost, total value) are shown as “also read” and are **not** used as the order price unless you tap **Use as price**. If the expiration or strike is not in the live Nasdaq chain, the app says so and snaps to the closest listed value. Unread fields stay blank (the ticket may still fill mid from the live quote after you apply).

Parser unit tests: `npm test`.

## Notes

- Crypto trades around the clock; the session label is still the US equity session.
- ^TNX is shown as a yield (percent).
- Intraday charts for listed stocks/ETFs come from Nasdaq (including pre-market). BTC/ETH charts come from CoinGecko. Charts for futures or the 10-year yield depend on the Yahoo fallback and may show “Chart unavailable” even when the quote is present.
