/* Conservative position marks: longs at bid, shorts at ask. Shared by the
   Positions screen and unit tests. Mid is computed for display only. */

function num(v) {
  const n = Number(v);
  return v == null || v === '' || !Number.isFinite(n) ? null : n;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function midFromSide(side) {
  if (!side) return null;
  const bid = num(side.bid);
  const ask = num(side.ask);
  const last = num(side.last);
  if (bid != null && ask != null) return round2((bid + ask) / 2);
  if (last != null) return last;
  if (bid != null) return bid;
  if (ask != null) return ask;
  return null;
}

function markBasisLabel(basis, qty) {
  if (basis === 'bid') return 'Marked at bid';
  if (basis === 'ask') return 'Marked at ask';
  if (basis === 'last') return Number(qty) < 0 ? 'Marked at last (no ask)' : 'Marked at last (no bid)';
  return null;
}

function conservativeMark(side, qty) {
  const bid = num(side?.bid);
  const ask = num(side?.ask);
  const last = num(side?.last);
  const mid = midFromSide({ bid, ask, last });
  const short = Number(qty) < 0;
  let mark = null;
  let basis = null;
  if (short) {
    if (ask != null) { mark = ask; basis = 'ask'; }
    else if (last != null) { mark = last; basis = 'last'; }
  } else {
    if (bid != null) { mark = bid; basis = 'bid'; }
    else if (last != null) { mark = last; basis = 'last'; }
  }
  return {
    mark,
    basis,
    basisLabel: markBasisLabel(basis, qty),
    mid,
    bid,
    ask,
    last,
  };
}

function positionValue(position, side) {
  const qty = Number(position.qty);
  const avg = Number(position.avg);
  const m = conservativeMark(side, qty);
  const cost = Number.isFinite(qty) && Number.isFinite(avg) ? qty * avg * 100 : null;
  const value = m.mark != null && Number.isFinite(qty) ? qty * m.mark * 100 : null;
  const gl = value != null && cost != null ? value - cost : null;
  const glPct = gl != null && cost != null && cost !== 0 ? (gl / Math.abs(cost)) * 100 : null;
  return { ...m, cost, value, gl, glPct };
}

function portfolioBasisLabel(statsList) {
  const used = [...new Set((statsList || []).filter((s) => s && s.mark != null).map((s) => s.basis))];
  if (!used.length) return null;
  if (used.length === 1) {
    if (used[0] === 'bid') return 'Marked at bid';
    if (used[0] === 'ask') return 'Marked at ask';
    if (used[0] === 'last') return 'Marked at last';
  }
  const parts = [];
  if (used.includes('bid')) parts.push('longs at bid');
  if (used.includes('ask')) parts.push('shorts at ask');
  if (used.includes('last')) parts.push('some at last');
  if (!parts.length) return null;
  return parts.join(', ').replace(/^./, (c) => c.toUpperCase());
}

export { midFromSide, conservativeMark, markBasisLabel, positionValue, portfolioBasisLabel, num, round2 };
if (typeof globalThis !== 'undefined') {
  globalThis.positionMark = { midFromSide, conservativeMark, markBasisLabel, positionValue, portfolioBasisLabel };
}
