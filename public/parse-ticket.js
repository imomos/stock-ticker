  const MONTHS = {
    JAN: 1, JANUARY: 1, FEB: 2, FEBRUARY: 2, MAR: 3, MARCH: 3, APR: 4, APRIL: 4,
    MAY: 5, JUN: 6, JUNE: 6, JUL: 7, JULY: 7, AUG: 8, AUGUST: 8,
    SEP: 9, SEPT: 9, SEPTEMBER: 9, OCT: 10, OCTOBER: 10, NOV: 11, NOVEMBER: 11,
    DEC: 12, DECEMBER: 12,
  };
  const ACTIONS = {
    'BUY TO OPEN': 'buy_open',
    'BUY TO CLOSE': 'buy_close',
    'SELL TO OPEN': 'sell_open',
    'SELL TO CLOSE': 'sell_close',
  };

  function pad(n) { return String(n).padStart(2, '0'); }
  function isoDate(y, m, d) {
    const year = Number(y);
    const month = Number(m);
    const day = Number(d);
    if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
    if (year < 1990 || year > 2100) return null;
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
    return `${year}-${pad(month)}-${pad(day)}`;
  }
  function yearFrom2(yy) {
    const n = Number(yy);
    if (!Number.isFinite(n)) return null;
    return n >= 70 ? 1900 + n : 2000 + n;
  }
  function money(s) {
    if (s == null) return null;
    const n = Number(String(s).replace(/[$,\s]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  function strikeFromOcc(digits) {
    const raw = String(digits);
    if (raw.length === 8) return Number(raw) / 1000;
    if (raw.length >= 5 && raw.endsWith('00')) return Number(raw) / 100; // 73500 -> 735.00
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  function normType(t) {
    if (!t) return null;
    const u = String(t).toUpperCase();
    if (u === 'P' || u === 'PUT' || u === 'PUTS') return 'put';
    if (u === 'C' || u === 'CALL' || u === 'CALLS') return 'call';
    return null;
  }

  // Light OCR typo cleanup that still has to look like a ticker/OCC string.
  function tidy(text) {
    return String(text || '')
      .replace(/\u00a0/g, ' ')
      .replace(/[|]/g, ' ')
      .replace(/[·•∙]/g, ' · ')
      .replace(/[\u2013\u2014]/g, '-');
  }


  const STOP_SYMBOLS = new Set([
    'PUT','PUTS','CALL','CALLS','QTY','BUY','SELL','DAY','OPEN','CLOSE','LIMIT','PRICE',
    'BID','ASK','MID','THE','FOR','AND','OPTION','OPTIONS','TOTAL','VALUE','DETAILS',
    'POSITIONS','OVERVIEW','RESEARCH','CURRENT','RELATED','CONTRACTS','OWNED','AVERAGE',
    'COST','TRADE','TYPE','LAST','MARK','LONG','SHORT','SHARES',
    ...Object.keys(MONTHS),
  ]);

  function parseLooseSymbol(text) {
    const u = text.toUpperCase();
    const before = u.match(/\b([A-Z]{1,6})\b[^\n]{0,60}\bOPTION\b/);
    if (before && !STOP_SYMBOLS.has(before[1])) return before[1];
    for (const line of u.split(/\n/)) {
      const m = line.trim().match(/^([A-Z]{1,5})(?:\b|\s|$)/);
      if (m && !STOP_SYMBOLS.has(m[1])) return m[1];
    }
    return null;
  }

  function parseOcc(chunk) {
    // Optional leading dash/minus (UI prefix, not a short-sale flag).
    // Formal: SPY261215C00740000  or short: -SPY270115P735
    const re = /(?:^|[^A-Z0-9])-?([A-Z]{1,6})(\d{6})([CP])(\d{1,8})(?=$|[^0-9])/g;
    const out = [];
    const seen = new Set();
    let m;
    while ((m = re.exec(chunk))) {
      const yy = m[2].slice(0, 2);
      const mo = m[2].slice(2, 4);
      const dd = m[2].slice(4, 6);
      const exp = isoDate(yearFrom2(yy), mo, dd);
      const strike = strikeFromOcc(m[4]);
      const type = normType(m[3]);
      if (!exp || strike == null || strike <= 0 || !type) continue;
      const key = m[1] + '|' + exp + '|' + type + '|' + strike;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ symbol: m[1], exp, type, strike, raw: m[0].trim() });
    }
    return out;
  }

  function parseWrittenContracts(text) {
    const out = [];
    const month = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');
    // SPY JAN 15 2027 $735 PUT   /  SPY Jan 15, 2027 $735 Put  /  SPY DEC 07 2026 735 P
    const re = new RegExp(
      '\\b([A-Z]{1,6})\\s+(' + month + ')\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\s+\\$?\\s*(\\d+(?:\\.\\d+)?)\\s+(PUTS?|CALLS?|\\bP\\b|\\bC\\b)\\b',
      'gi'
    );
    let m;
    while ((m = re.exec(text))) {
      const exp = isoDate(m[4], MONTHS[m[2].toUpperCase().replace(/\.$/, '')], m[3]);
      const strike = Number(m[5]);
      const type = normType(m[6]);
      if (exp && type && strike > 0) out.push({ symbol: m[1].toUpperCase(), exp, strike, type, raw: m[0] });
    }
    // SPY 01/15/2027 735 P   or  SPY 1/15/27 $735 PUT
    const re2 = /\b([A-Z]{1,6})\s+(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\s+\$?\s*(\d+(?:\.\d+)?)\s+(PUTS?|CALLS?|\bP\b|\bC\b)\b/gi;
    while ((m = re2.exec(text))) {
      const y = m[4].length === 2 ? yearFrom2(m[4]) : m[4];
      const exp = isoDate(y, m[2], m[3]);
      const strike = Number(m[5]);
      const type = normType(m[6]);
      if (exp && type && strike > 0) out.push({ symbol: m[1].toUpperCase(), exp, strike, type, raw: m[0] });
    }
    return out;
  }

  function parseOptionHeadline(text) {
    // "Option · Buy · 13 · Jan 15, 2027 $735 Put"
    const month = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');
    const re = new RegExp(
      'Option\\s*[·•\\-+:|./]*\\s*(Buy|Sell)\\s*[·•\\-+:|./]*\\s*(\\d+)\\s*[·•\\-+:|./]*\\s*(' + month + ')\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\s+\\$?\\s*(\\d+(?:\\.\\d+)?)\\s+(PUTS?|CALLS?|P|C)\\b',
      'i'
    );
    const m = text.match(re);
    if (!m) return null;
    return {
      side: m[1].toLowerCase() === 'sell' ? 'sell' : 'buy',
      qty: Number(m[2]),
      exp: isoDate(m[5], MONTHS[m[3].toUpperCase()], m[4]),
      strike: Number(m[6]),
      type: normType(m[7]),
      raw: m[0],
    };
  }


  function parseMonthDate(chunk) {
    if (!chunk) return null;
    const month = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');
    let m = chunk.match(new RegExp('(' + month + ')\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})', 'i'));
    if (m) return isoDate(m[3], MONTHS[m[1].toUpperCase().replace(/\.$/, '')], m[2]);
    m = chunk.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (m) return isoDate(m[1], m[2], m[3]);
    m = chunk.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
    if (m) return isoDate(m[3].length === 2 ? yearFrom2(m[3]) : m[3], m[1], m[2]);
    return null;
  }

  function parseLabeledFields(text) {
    const out = {};
    const exp = text.match(/Expiration\s*[:\-]?\s*([^\n]+)/i);
    if (exp) {
      const d = parseMonthDate(exp[1]);
      if (d) out.exp = d;
    }
    const strike = text.match(/Strike\s*[:\-]?\s*\$?\s*(\d+(?:\.\d+)?)/i);
    if (strike) out.strike = Number(strike[1]);
    const typ = text.match(/(?:Option\s+type|Type)\s*[:\-]?\s*(PUTS?|CALLS?)\b/i);
    if (typ) out.type = normType(typ[1]);
    if (!out.type) {
      const lone = text.match(/(?:^|\n)\s*(PUTS?|CALLS?)\s*(?:\n|$)/i);
      if (lone) out.type = normType(lone[1]);
    }
    return out;
  }

  function parseAction(text) {
    const u = text.toUpperCase().replace(/\s+/g, ' ');
    for (const [label, value] of Object.entries(ACTIONS)) {
      const re = new RegExp(label.replace(/ /g, '\\s+'));
      if (re.test(u)) return value;
    }
    return null;
  }

  function parseQty(text) {
    const patterns = [
      /Contracts?\s+owned\s*[:\-]?\s*(\d{1,6})/i,
      /Qty(?:uantity)?\s*[:\-#]?\s*(\d{1,6})/i,
      /Quantity\s*[:\-]?\s*(\d{1,6})/i,
      /(\d{1,6})\s+contracts?\b/i,
    ];
    for (const re of patterns) {
      const m = text.match(re);
      if (m) {
        const n = Number(m[1]);
        if (n > 0) return { qty: n, source: m[0].trim() };
      }
    }
    return null;
  }

  function parseLabeledPrice(text) {
    // Only explicitly labeled order prices become `price`. Mark / average cost stay in extras.
    const re = /(?:Limit(?:\s+price)?|Order\s+price|Fill\s+price|Price)\s*[:\-]?\s*\$?\s*(\d+(?:,\d{3})*(?:\.\d{1,4})?)/i;
    const m = text.match(re);
    if (!m) return null;
    // Reject "Average cost $13.37" / "Last price" already handled separately; the re requires Limit/Order/Fill/Price.
    // "Total value" won't match. "Average cost" won't match (cost ≠ price token here unless "Price").
    // Guard: if the match is part of "Average ... Price" skip.
    const start = m.index;
    const before = text.slice(Math.max(0, start - 16), start);
    if (/average|last|mark|bid|ask|mid/i.test(before)) return null;
    return money(m[1]);
  }

  function parseExtras(text) {
    const extras = {};
    const avg = text.match(/Average\s+cost\s*[:\-]?\s*\$?\s*(\d+(?:,\d{3})*(?:\.\d{1,4})?)/i);
    if (avg) extras.averageCost = money(avg[1]);
    const tot = text.match(/Total\s+value\s*[:\-]?\s*\$?\s*(\d+(?:,\d{3})*(?:\.\d{1,4})?)/i);
    if (tot) extras.totalValue = money(tot[1]);
    // Current mark under an OCC header: "$12.83 -$0.69 (-5.10%)" or "$12.83-$0.69 (-5.10%)"
    const mark = text.match(/\$(\d+(?:,\d{3})*(?:\.\d{1,4})?)\s*-?\s*\$?-?\s*\d+(?:\.\d+)?\s*\(\s*-?\d+(?:\.\d+)?%\s*\)/);
    if (mark) extras.last = money(mark[1]);
    const lastLbl = text.match(/\bLast(?:\s+price)?\s*[:\-]?\s*\$?\s*(\d+(?:\.\d{1,4})?)/i);
    if (lastLbl && extras.last == null) extras.last = money(lastLbl[1]);
    return extras;
  }

  function parseTicketText(input) {
    const raw = String(input || '');
    const text = tidy(raw);
    const upper = text.toUpperCase();
    const notes = [];
    const result = {
      symbol: null,
      action: null,
      qty: null,
      exp: null,
      strike: null,
      type: null,
      price: null,
      extras: {},
      notes,
      raw: raw.trim(),
    };

    const occ = parseOcc(upper);
    const written = parseWrittenContracts(upper);
    const headline = parseOptionHeadline(text);

    if (occ.length) {
      const c = occ[0];
      result.symbol = c.symbol;
      result.exp = c.exp;
      result.strike = c.strike;
      result.type = c.type;
      if (occ.length > 1) notes.push('More than one OCC symbol was read; using ' + c.raw + '.');
    }
    if (!result.symbol && written.length) {
      Object.assign(result, { symbol: written[0].symbol, exp: written[0].exp, strike: written[0].strike, type: written[0].type });
    } else if (written.length && result.symbol && written[0].symbol === result.symbol) {
      // Written form can confirm / fill gaps
      if (result.exp == null) result.exp = written[0].exp;
      if (result.strike == null) result.strike = written[0].strike;
      if (result.type == null) result.type = written[0].type;
    }
    if (headline) {
      if (result.exp == null) result.exp = headline.exp;
      if (result.strike == null) result.strike = headline.strike;
      if (result.type == null) result.type = headline.type;
      if (result.qty == null && headline.qty) result.qty = headline.qty;
    }
    const labeled = parseLabeledFields(text);
    if (result.exp == null && labeled.exp) result.exp = labeled.exp;
    if (result.strike == null && labeled.strike) result.strike = labeled.strike;
    if (result.type == null && labeled.type) result.type = labeled.type;
    if (!result.symbol && (result.exp || result.strike || result.type || result.qty)) {
      result.symbol = parseLooseSymbol(text);
    }

    const action = parseAction(text);
    if (action) result.action = action;
    else if (headline && headline.side) {
      // Only "Buy" / "Sell" was visible — do not invent to-open vs to-close.
      result.side = headline.side;
      notes.push('Read "' + headline.side + '" but not “to open” or “to close”. Action was left unset.');
    }

    const q = parseQty(text);
    if (q) result.qty = q.qty;

    result.price = parseLabeledPrice(text);
    result.extras = parseExtras(text);

    const filled = ['symbol', 'action', 'qty', 'exp', 'strike', 'type', 'price'].filter((k) => result[k] != null);
    if (!filled.length && !Object.keys(result.extras).length) {
      notes.push('No option fields could be read. Try a tighter crop or a clearer screenshot.');
    }
    return result;
  }

  function nearestDate(target, dates) {
    if (!target || !dates?.length) return null;
    if (dates.includes(target)) return target;
    const t = Date.parse(target + 'T00:00:00Z');
    let best = dates[0];
    let bestAbs = Math.abs(Date.parse(best + 'T00:00:00Z') - t);
    for (const d of dates) {
      const a = Math.abs(Date.parse(d + 'T00:00:00Z') - t);
      if (a < bestAbs) { best = d; bestAbs = a; }
    }
    return best;
  }
  function nearestStrike(target, strikes) {
    if (target == null || !strikes?.length) return null;
    if (strikes.some((s) => Number(s) === Number(target))) return Number(target);
    return strikes.reduce((b, s) => Math.abs(s - target) < Math.abs(b - target) ? s : b, strikes[0]);
  }

  function snapParsedToChain(parsed, chain) {
    const notes = [...(parsed.notes || [])];
    const out = { ...parsed, extras: { ...(parsed.extras || {}) }, notes, snappedExp: null, snappedStrike: null };
    const dates = (chain?.expirations || []).map((e) => (typeof e === 'string' ? e : e.date)).filter(Boolean);
    const strikes = (chain?.strikes || []).map((s) => (typeof s === 'number' ? s : s.strike)).filter((n) => n != null);
    if (out.exp) {
      if (!dates.length) {
        notes.push('Expiration ' + out.exp + ' was read, but no real expiration list was available to confirm it.');
      } else if (!dates.includes(out.exp)) {
        const snap = nearestDate(out.exp, dates);
        out.snappedExp = snap;
        notes.push('Expiration ' + out.exp + ' is not in the listed chain. Closest listed expiration is ' + snap + '.');
        out.exp = snap;
      }
    }
    if (out.strike != null) {
      if (!strikes.length) {
        notes.push('Strike ' + out.strike + ' was read, but no real strike list was available to confirm it.');
      } else if (!strikes.some((s) => Number(s) === Number(out.strike))) {
        const snap = nearestStrike(out.strike, strikes);
        out.snappedStrike = snap;
        notes.push('Strike ' + out.strike + ' is not in the listed chain. Closest listed strike is ' + snap + '.');
        out.strike = snap;
      }
    }
    return out;
  }


export { parseTicketText, snapParsedToChain, nearestDate, nearestStrike };
if (typeof globalThis !== 'undefined') {
  globalThis.parseTicketText = parseTicketText;
  globalThis.snapParsedToChain = snapParsedToChain;
  globalThis.TickerParse = { parseTicketText, snapParsedToChain, nearestDate, nearestStrike };
}
