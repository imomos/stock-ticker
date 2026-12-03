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
- Tap a symbol for an intraday chart and basic stats.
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

## Notes

- Crypto trades around the clock; the session label is still the US equity session.
- ^TNX is shown as a yield (percent).
- Intraday charts for listed stocks/ETFs come from Nasdaq (including pre-market). BTC/ETH charts come from CoinGecko. Charts for futures or the 10-year yield depend on the Yahoo fallback and may show “Chart unavailable” even when the quote is present.
