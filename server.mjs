// Standalone stock ticker — Node http, no API keys, no Link/mOmO connection.
// Proxies public quotes (CNBC, Nasdaq fallback, Yahoo fallback) and charts.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FETCH_MS = 8000;
const QUOTE_TTL_MS = 4_000;
const CHART_TTL_MS = 30_000;
const MAX_SYMBOLS = 40;
const SYMBOL_RE = /^[A-Za-z0-9.^*=@-]{1,15}$/;
const TZ = 'America/Los_Angeles';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

// Canonical display symbol -> upstream mappings. Verified on this box Dec 3, 2026.
const ALIASES = {
  'BTC-USD': { cnbc: 'BTC.CM=', gecko: 'bitcoin' },
  BTCUSD: { cnbc: 'BTC.CM=', gecko: 'bitcoin', display: 'BTC-USD' },
  BTC: { cnbc: 'BTC.CM=', gecko: 'bitcoin', display: 'BTC-USD' },
  'ETH-USD': { cnbc: 'ETH.CM=', gecko: 'ethereum' },
  ETHUSD: { cnbc: 'ETH.CM=', gecko: 'ethereum', display: 'ETH-USD' },
  ETH: { cnbc: 'ETH.CM=', gecko: 'ethereum', display: 'ETH-USD' },
  'CL=F': { cnbc: '@CL.1' },
  'CL.1': { cnbc: '@CL.1', display: 'CL=F' },
  '@CL.1': { cnbc: '@CL.1', display: 'CL=F' },
  CL: { cnbc: '@CL.1', display: 'CL=F' },
  OIL: { cnbc: '@CL.1', display: 'CL=F' },
  WTI: { cnbc: '@CL.1', display: 'CL=F' },
  '^TNX': { cnbc: 'US10Y' },
  TNX: { cnbc: 'US10Y', display: '^TNX' },
  US10Y: { cnbc: 'US10Y', display: '^TNX' },
  '10Y': { cnbc: 'US10Y', display: '^TNX' },
};

const KNOWN_ETFS = new Set([
  'SPY', 'QQQ', 'IWM', 'DIA', 'VOO', 'VTI', 'VTV', 'VO', 'VB', 'VEA', 'VWO',
  'TLT', 'IEF', 'SHY', 'LQD', 'HYG', 'BND', 'AGG',
  'GLD', 'SLV', 'IAU', 'GDX',
  'XLF', 'XLE', 'XLK', 'XLV', 'XLI', 'XLY', 'XLP', 'XLU', 'XLB', 'XLRE', 'XLC',
  'SMH', 'SOXX', 'ARKK', 'USO', 'UNG',
  'TQQQ', 'SQQQ', 'UPRO', 'SPXU', 'UVXY', 'VXX',
  'EEM', 'EFA', 'IYR', 'XBI', 'XOP', 'KRE',
]);

// NYSE full closures, observed in America/Los_Angeles calendar dates.
const US_MARKET_HOLIDAYS = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
  '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31',
  '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]);

const cache = new Map();
const inflight = new Map();
const assetClassMemo = new Map();

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(payload);
}

async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  if (inflight.has(key)) return inflight.get(key);
  const pending = (async () => {
    try {
      const value = await fn();
      cache.set(key, { at: Date.now(), value });
      return value;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, pending);
  return pending;
}

function parseNumber(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).trim();
  if (!s || s === '--' || s === 'NA' || s === 'N/A' || s === 'n/a') return null;
  const n = Number(s.replace(/[%$,+\s]/g, '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function hasPercent(v) {
  return typeof v === 'string' && v.includes('%');
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function normalizeSymbol(raw) {
  return String(raw || '').trim().toUpperCase();
}

function aliasOf(symbol) {
  return ALIASES[symbol] || null;
}

function displaySymbol(symbol) {
  return aliasOf(symbol)?.display || symbol;
}

function cnbcSymbol(symbol) {
  return aliasOf(symbol)?.cnbc || symbol;
}

function isYield(symbol, rawLast) {
  if (hasPercent(rawLast)) return true;
  const d = displaySymbol(symbol);
  return d === '^TNX' || d === 'US10Y' || d === 'TNX';
}

function parseCnbcDate(s) {
  if (!s) return null;
  const iso = String(s).replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatPT(date, withSeconds = false) {
  if (!date) return null;
  const opts = {
    timeZone: TZ,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  };
  if (withSeconds) opts.second = '2-digit';
  return `${new Intl.DateTimeFormat('en-US', opts).format(date)} PT`;
}

function ptParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const g = (t) => parts.find((p) => p.type === t)?.value;
  let hour = Number(g('hour'));
  if (hour === 24) hour = 0;
  const ymd = `${g('year')}-${g('month')}-${g('day')}`;
  return {
    weekday: g('weekday'),
    ymd,
    hour,
    minute: Number(g('minute')),
    minutes: hour * 60 + Number(g('minute')),
  };
}

export function marketSession(now = new Date()) {
  const p = ptParts(now);
  const weekend = p.weekday === 'Sat' || p.weekday === 'Sun';
  const holiday = US_MARKET_HOLIDAYS.has(p.ymd);
  let status = 'closed';
  if (!weekend && !holiday) {
    // Pre-market 4:00–9:30 ET = 1:00–6:30 PT; regular 6:30 AM–1:00 PM PT; after hours until 5:00 PM PT.
    if (p.minutes >= 60 && p.minutes < 390) status = 'pre-market';
    else if (p.minutes >= 390 && p.minutes < 780) status = 'open'; // 6:30 AM–1:00 PM PT
    else if (p.minutes >= 780 && p.minutes < 1020) status = 'after-hours'; // 1:00–5:00 PM PT
    else status = 'closed';
  }
  const labels = {
    open: 'OPEN',
    closed: 'CLOSED',
    'pre-market': 'PRE-MARKET',
    'after-hours': 'AFTER HOURS',
  };
  return {
    status,
    label: labels[status],
    timezone: TZ,
    asOf: now.toISOString(),
    asOfLabel: formatPT(now, true),
    holiday: Boolean(holiday),
    weekend: Boolean(weekend),
  };
}

async function fetchText(url, headers = {}, timeoutMs = FETCH_MS) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: ctrl.signal,
      headers: { 'user-agent': UA, accept: 'application/json,text/plain,*/*', ...headers },
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } catch (err) {
    const reason = err.name === 'AbortError' ? 'timeout' : err.message || 'network error';
    return { ok: false, status: 0, text: '', reason };
  } finally {
    clearTimeout(t);
  }
}

async function fetchJson(url, headers) {
  const r = await fetchText(url, headers);
  if (!r.ok) return { ...r, json: null };
  try {
    return { ...r, json: JSON.parse(r.text) };
  } catch {
    return { ok: false, status: r.status, text: r.text, json: null, reason: 'not json' };
  }
}

function freshness(isRealtime, asOfDate) {
  const delayed = isRealtime !== true;
  return {
    delayed,
    freshness: delayed ? 'delayed' : 'live',
    asOf: asOfDate ? asOfDate.toISOString() : null,
    asOfLabel: formatPT(asOfDate, true),
  };
}

function emptyQuote(symbol, error, tried = []) {
  return {
    ok: false,
    unavailable: true,
    symbol: displaySymbol(symbol),
    name: null,
    price: null,
    change: null,
    changePct: null,
    high: null,
    low: null,
    open: null,
    previousClose: null,
    volume: null,
    error: error || 'unavailable',
    sourcesTried: tried,
  };
}


// Nasdaq chart `x` values are Eastern wall-clock times encoded as UTC milliseconds
// (04:00Z means 4:00 AM ET, not 4:00 AM UTC). Convert to a real instant.
function easternWallMsToUtc(ms) {
  const fake = new Date(Number(ms));
  if (Number.isNaN(fake.getTime())) return null;
  const y = fake.getUTCFullYear();
  const mon = fake.getUTCMonth();
  const d = fake.getUTCDate();
  const h = fake.getUTCHours();
  const min = fake.getUTCMinutes();
  const s = fake.getUTCSeconds();
  const wanted = Date.UTC(y, mon, d, h, min, s);
  let utc = wanted;
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      hourCycle: 'h23',
    }).formatToParts(new Date(utc));
    const g = (type) => Number(parts.find((p) => p.type === type)?.value);
    let hour = g('hour');
    if (hour === 24) hour = 0;
    const asIf = Date.UTC(g('year'), g('month') - 1, g('day'), hour, g('minute'), g('second'));
    utc -= asIf - wanted;
  }
  return utc;
}

function flattenCnbc(json) {
  const block =
    json?.FormattedQuoteResult?.FormattedQuote || json?.QuickQuoteResult?.QuickQuote;
  if (!block) return [];
  return Array.isArray(block) ? block : [block];
}

function cnbcToQuote(q, requestedSymbol) {
  const rawLast = q.last;
  const price = parseNumber(rawLast);
  if (price == null) return null;
  const change = parseNumber(q.change);
  let changePct = parseNumber(q.change_pct);
  const previousClose = parseNumber(q.previous_day_closing);
  const asOf = parseCnbcDate(q.last_time);
  const isRealtime = String(q.realTime) === 'true';
  const statusRaw = String(q.curmktstatus || q.mainmktstatus || '');
  let marketStatus = null;
  if (/PRE/i.test(statusRaw)) marketStatus = 'pre-market';
  else if (/POST|AFTER/i.test(statusRaw)) marketStatus = 'after-hours';
  else if (/^REG/i.test(statusRaw) || /^OPEN$/i.test(statusRaw)) marketStatus = 'open';
  else if (/CLOSE/i.test(statusRaw)) marketStatus = 'closed';

  const symbol = requestedSymbol || q.symbol;
  return {
    ok: true,
    unavailable: false,
    symbol: displaySymbol(symbol),
    name: q.name || q.shortName || displaySymbol(symbol),
    price,
    change,
    changePct,
    high: parseNumber(q.high),
    low: parseNumber(q.low),
    open: parseNumber(q.open),
    previousClose,
    volume: parseNumber(q.volume) ?? parseNumber(q.volume_alt),
    exchange: q.exchange || null,
    unit: isYield(symbol, rawLast) ? 'percent' : 'usd',
    currency: 'USD',
    marketStatus,
    source: 'CNBC',
    ...freshness(isRealtime, asOf),
  };
}

async function cnbcQuotes(symbols) {
  if (!symbols.length) return { ok: false, reason: 'no symbols', quotes: [] };
  const list = symbols.map((s) => encodeURIComponent(s)).join('%7C');
  const url = `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${list}&requestMethod=itv&noform=1&partnerId=2&output=json`;
  const r = await fetchJson(url, {
    referer: 'https://www.cnbc.com/',
    origin: 'https://www.cnbc.com',
    accept: 'application/json',
  });
  if (!r.ok || !r.json) return { ok: false, reason: r.reason || `HTTP ${r.status}`, quotes: [] };
  return { ok: true, quotes: flattenCnbc(r.json), reason: null };
}

async function nasdaqQuote(symbol, assetClass) {
  const url = `https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/info?assetclass=${assetClass}`;
  const r = await fetchJson(url, {
    origin: 'https://www.nasdaq.com',
    referer: `https://www.nasdaq.com/market-activity/${assetClass === 'etf' ? 'etf' : 'stocks'}/${symbol.toLowerCase()}`,
    accept: 'application/json',
  });
  const data = r.json?.data;
  if (!r.ok || !data || !data.symbol) {
    const msg = r.json?.status?.bCodeMessage?.[0]?.errorMessage || r.reason || `HTTP ${r.status}`;
    return { ok: false, reason: msg, status: r.status };
  }
  const p = data.primaryData || {};
  const price = parseNumber(p.lastSalePrice);
  if (price == null) return { ok: false, reason: 'Nasdaq quote had no last price' };
  const change = parseNumber(p.netChange);
  const changePct = parseNumber(p.percentageChange);
  const asOf = p.lastTradeTimestamp ? new Date(p.lastTradeTimestamp) : null;
  // lastTradeTimestamp like "Dec 3, 2026 2:18 PM ET" — Date may be Invalid. Keep null if unparsable.
  let asOfDate = asOf && !Number.isNaN(asOf.getTime()) ? asOf : null;
  if (!asOfDate && p.lastTradeTimestamp) {
    // Try appending timezone abbreviation via replacement.
    const fixed = String(p.lastTradeTimestamp).replace(/\sET$/, ' EST');
    const d2 = new Date(fixed);
    if (!Number.isNaN(d2.getTime())) asOfDate = d2;
  }
  let previousClose = null;
  if (change != null) previousClose = round4(price - change);
  let marketStatus = null;
  const ms = String(data.marketStatus || '');
  if (/pre/i.test(ms)) marketStatus = 'pre-market';
  else if (/after|post/i.test(ms)) marketStatus = 'after-hours';
  else if (/open/i.test(ms)) marketStatus = 'open';
  else if (/close/i.test(ms)) marketStatus = 'closed';
  return {
    ok: true,
    quote: {
      ok: true,
      unavailable: false,
      symbol: displaySymbol(symbol),
      name: data.companyName || displaySymbol(symbol),
      price,
      change,
      changePct,
      high: parseNumber(data.keyStats?.dayHigh?.value ?? p.high),
      low: parseNumber(data.keyStats?.dayLow?.value ?? p.low),
      open: null,
      previousClose,
      volume: parseNumber(p.volume),
      exchange: data.exchange || null,
      unit: 'usd',
      currency: 'USD',
      marketStatus,
      source: 'Nasdaq',
      ...freshness(p.isRealTime === true, asOfDate),
    },
  };
}

async function lookupNasdaqQuote(symbol) {
  const hint = assetClassMemo.get(symbol) || (KNOWN_ETFS.has(symbol) ? 'etf' : 'stocks');
  const first = await nasdaqQuote(symbol, hint);
  if (first.ok) {
    assetClassMemo.set(symbol, hint);
    return first;
  }
  const other = hint === 'etf' ? 'stocks' : 'etf';
  const second = await nasdaqQuote(symbol, other);
  if (second.ok) {
    assetClassMemo.set(symbol, other);
    return second;
  }
  return first.reason ? first : second;
}

async function yahooQuote(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
  const r = await fetchJson(url, {
    referer: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`,
    origin: 'https://finance.yahoo.com',
    accept: 'application/json',
  });
  const result = r.json?.chart?.result?.[0];
  const meta = result?.meta;
  if (!r.ok || !meta || meta.regularMarketPrice == null) {
    return { ok: false, reason: r.status === 429 ? 'Yahoo rate-limited' : r.reason || `HTTP ${r.status}` };
  }
  const price = parseNumber(meta.regularMarketPrice);
  const previousClose = parseNumber(meta.chartPreviousClose ?? meta.previousClose ?? meta.regularMarketPreviousClose);
  const change = price != null && previousClose != null ? round4(price - previousClose) : null;
  const changePct = change != null && previousClose ? (change / previousClose) * 100 : null;
  const asOf = meta.regularMarketTime ? new Date(meta.regularMarketTime * 1000) : null;
  const delayedBy = Number(meta.exchangeDataDelayedBy || 0);
  const isRealtime = delayedBy === 0;
  const state = String(meta.marketState || '');
  let marketStatus = 'closed';
  if (state === 'REGULAR') marketStatus = 'open';
  else if (state === 'PRE' || state === 'PREPRE') marketStatus = 'pre-market';
  else if (state === 'POST' || state === 'POSTPOST') marketStatus = 'after-hours';
  return {
    ok: true,
    quote: {
      ok: true,
      unavailable: false,
      symbol: displaySymbol(symbol),
      name: meta.shortName || meta.longName || displaySymbol(symbol),
      price,
      change,
      changePct,
      high: parseNumber(meta.regularMarketDayHigh),
      low: parseNumber(meta.regularMarketDayLow),
      open: parseNumber(meta.regularMarketOpen),
      previousClose,
      volume: parseNumber(meta.regularMarketVolume),
      exchange: meta.exchangeName || null,
      unit: isYield(symbol) ? 'percent' : 'usd',
      currency: meta.currency || 'USD',
      marketStatus,
      source: 'Yahoo Finance',
      delaySeconds: delayedBy,
      ...freshness(isRealtime, asOf),
    },
  };
}

function mapCnbcRows(rows) {
  const map = new Map();
  for (const row of rows) {
    if (row?.symbol) map.set(normalizeSymbol(row.symbol), row);
  }
  return map;
}

export async function getQuotes(requested) {
  const unique = [];
  const seen = new Set();
  for (const raw of requested) {
    const s = normalizeSymbol(raw);
    if (!s || !SYMBOL_RE.test(s) || seen.has(s)) continue;
    seen.add(s);
    unique.push(s);
    if (unique.length >= MAX_SYMBOLS) break;
  }
  if (!unique.length) {
    return { ok: false, error: 'No valid symbols were requested.', quotes: [], market: marketSession() };
  }

  const cacheKey = `quotes:${unique.join(',')}`;
  return cached(cacheKey, QUOTE_TTL_MS, async () => {
    const cnbcIds = unique.map(cnbcSymbol);
    const cnbc = await cnbcQuotes(cnbcIds);
    const cnbcMap = mapCnbcRows(cnbc.quotes || []);

    const quotes = [];
    for (const s of unique) {
      const tried = [];
      const cSym = cnbcSymbol(s);
      const row = cnbcMap.get(normalizeSymbol(cSym));
      if (row) {
        const q = cnbcToQuote(row, s);
        if (q) {
          quotes.push(q);
          continue;
        }
        tried.push('CNBC had no usable price');
      } else {
        tried.push(cnbc.ok ? `CNBC had no row for ${cSym}` : `CNBC failed (${cnbc.reason || 'no data'})`);
      }

      // Nasdaq only makes sense for listed stocks/ETFs, not futures/crypto/yields.
      const skipNasdaq = Boolean(aliasOf(s)?.cnbc && aliasOf(s).cnbc !== s);
      if (!skipNasdaq) {
        const nq = await lookupNasdaqQuote(s);
        if (nq.ok) {
          quotes.push(nq.quote);
          continue;
        }
        tried.push(`Nasdaq failed (${nq.reason || 'no data'})`);
      }

      const ySymbol = s;
      const y = await yahooQuote(ySymbol);
      if (y.ok) {
        quotes.push(y.quote);
        continue;
      }
      tried.push(`Yahoo failed (${y.reason || 'no data'})`);
      quotes.push(emptyQuote(s, 'unavailable', tried));
    }

    return {
      ok: quotes.some((q) => q.ok),
      quotes,
      market: marketSession(),
      fetchedAt: new Date().toISOString(),
      fetchedAtLabel: formatPT(new Date(), true),
    };
  });
}

async function nasdaqChart(symbol, assetClass) {
  const url = `https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/chart?assetclass=${assetClass}`;
  const r = await fetchJson(url, {
    origin: 'https://www.nasdaq.com',
    referer: `https://www.nasdaq.com/market-activity/${assetClass === 'etf' ? 'etf' : 'stocks'}/${symbol.toLowerCase()}`,
    accept: 'application/json',
  });
  const data = r.json?.data;
  const points = (data?.chart || [])
    .map((pt) => {
      const t = easternWallMsToUtc(pt.x);
      const p = parseNumber(pt.y);
      if (t == null || p == null) return null;
      return { t, p };
    })
    .filter(Boolean);
  if (!points.length) {
    const msg = r.json?.status?.bCodeMessage?.[0]?.errorMessage || r.reason || `HTTP ${r.status}`;
    return { ok: false, reason: msg };
  }
  return {
    ok: true,
    symbol: displaySymbol(symbol),
    name: data.company || displaySymbol(symbol),
    previousClose: parseNumber(data.previousClose),
    last: parseNumber(data.lastSalePrice),
    change: parseNumber(data.netChange),
    changePct: parseNumber(data.percentageChange),
    volume: parseNumber(data.volume),
    source: 'Nasdaq',
    points,
    asOfLabel: data.timeAsOf ? `${data.timeAsOf}` : formatPT(new Date(points[points.length - 1].t)),
    delayed: false,
    freshness: 'live',
  };
}

async function geckoChart(coinId, display) {
  const url = `https://api.coingecko.com/api/v3/coins/${encodeURIComponent(coinId)}/market_chart?vs_currency=usd&days=1`;
  const r = await fetchJson(url, { accept: 'application/json' });
  const series = r.json?.prices;
  if (!r.ok || !Array.isArray(series) || !series.length) {
    return { ok: false, reason: r.reason || `HTTP ${r.status}` };
  }
  const points = series
    .map(([t, p]) => {
      const tt = Number(t);
      const pp = parseNumber(p);
      if (!Number.isFinite(tt) || pp == null) return null;
      return { t: tt, p: pp };
    })
    .filter(Boolean);
  if (!points.length) return { ok: false, reason: 'CoinGecko chart had no points' };
  return {
    ok: true,
    symbol: display,
    name: display,
    previousClose: points[0].p,
    last: points[points.length - 1].p,
    change: null,
    changePct: null,
    volume: null,
    source: 'CoinGecko',
    points,
    asOfLabel: formatPT(new Date(points[points.length - 1].t), true),
    delayed: false,
    freshness: 'live',
  };
}

async function yahooChart(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=1d&includePrePost=true`;
  const r = await fetchJson(url, {
    referer: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`,
    origin: 'https://finance.yahoo.com',
    accept: 'application/json',
  });
  const result = r.json?.chart?.result?.[0];
  const ts = result?.timestamp;
  const closes = result?.indicators?.quote?.[0]?.close;
  if (!r.ok || !Array.isArray(ts) || !Array.isArray(closes)) {
    return { ok: false, reason: r.status === 429 ? 'Yahoo rate-limited' : r.reason || `HTTP ${r.status}` };
  }
  const points = [];
  for (let i = 0; i < ts.length; i++) {
    const p = parseNumber(closes[i]);
    const t = Number(ts[i]) * 1000;
    if (p == null || !Number.isFinite(t)) continue;
    points.push({ t, p });
  }
  if (!points.length) return { ok: false, reason: 'Yahoo chart had no points' };
  const meta = result.meta || {};
  const delayedBy = Number(meta.exchangeDataDelayedBy || 0);
  return {
    ok: true,
    symbol: displaySymbol(symbol),
    name: meta.shortName || displaySymbol(symbol),
    previousClose: parseNumber(meta.chartPreviousClose ?? meta.previousClose),
    last: parseNumber(meta.regularMarketPrice) ?? points[points.length - 1].p,
    change: null,
    changePct: null,
    volume: parseNumber(meta.regularMarketVolume),
    source: 'Yahoo Finance',
    points,
    asOfLabel: formatPT(new Date(points[points.length - 1].t), true),
    delayed: delayedBy > 0,
    freshness: delayedBy > 0 ? 'delayed' : 'live',
    delaySeconds: delayedBy,
  };
}

export async function getChart(raw) {
  const s = normalizeSymbol(raw);
  if (!s || !SYMBOL_RE.test(s)) {
    return { ok: false, error: 'Invalid symbol.', points: [] };
  }
  return cached(`chart:${s}`, CHART_TTL_MS, async () => {
    const tried = [];
    const a = aliasOf(s);
    if (a?.gecko) {
      const g = await geckoChart(a.gecko, displaySymbol(s));
      if (g.ok) return { ...g, ok: true };
      tried.push(`CoinGecko failed (${g.reason || 'no data'})`);
    }
    if (!a || a.cnbc === s || !a.cnbc) {
      const hint = assetClassMemo.get(s) || (KNOWN_ETFS.has(s) ? 'etf' : 'stocks');
      const first = await nasdaqChart(s, hint);
      if (first.ok) {
        assetClassMemo.set(s, hint);
        return first;
      }
      tried.push(`Nasdaq ${hint} failed (${first.reason || 'no data'})`);
      const other = hint === 'etf' ? 'stocks' : 'etf';
      const second = await nasdaqChart(s, other);
      if (second.ok) {
        assetClassMemo.set(s, other);
        return second;
      }
      tried.push(`Nasdaq ${other} failed (${second.reason || 'no data'})`);
    }
    // Yahoo as last resort (covers futures/yields when not rate-limited).
    const y = await yahooChart(s);
    if (y.ok) return y;
    tried.push(`Yahoo failed (${y.reason || 'no data'})`);
    return { ok: false, error: 'unavailable', symbol: displaySymbol(s), points: [], sourcesTried: tried };
  });
}

async function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  if (rel.includes('..')) {
    send(res, 400, 'Bad path', 'text/plain; charset=utf-8');
    return;
  }
  const filePath = path.join(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    send(res, 400, 'Bad path', 'text/plain; charset=utf-8');
    return;
  }
  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    send(res, 200, data, MIME[ext] || 'application/octet-stream');
  } catch {
    send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  }
}

function readSymbols(url) {
  const raw = url.searchParams.get('symbols') || url.searchParams.get('symbol') || '';
  return raw.split(/[,\s]+/).filter(Boolean);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, { ok: false, error: 'Method not allowed' });
      return;
    }
    if (url.pathname === '/health') {
      send(res, 200, { ok: true, service: 'stock-ticker' });
      return;
    }
    if (url.pathname === '/api/quotes') {
      const result = await getQuotes(readSymbols(url));
      send(res, result.ok || result.quotes?.length ? 200 : 400, result);
      return;
    }
    if (url.pathname === '/api/market') {
      send(res, 200, { ok: true, market: marketSession() });
      return;
    }
    const chartMatch = url.pathname.match(/^\/api\/chart\/(.+)$/);
    if (chartMatch) {
      let chartSym = chartMatch[1];
      try { chartSym = decodeURIComponent(chartSym); } catch { /* keep raw */ }
      const result = await getChart(chartSym);
      send(res, result.ok ? 200 : 404, result);
      return;
    }
    await serveStatic(req, res, url);
  } catch (err) {
    send(res, 500, { ok: false, error: 'Server error' });
    console.error(err);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`stock-ticker listening on http://${HOST}:${PORT}`);
});
