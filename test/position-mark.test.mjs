import {
  midFromSide, conservativeMark, positionValue, portfolioBasisLabel, markBasisLabel,
} from '../public/position-mark.js';

let failed = 0;
function assert(name, cond, detail) {
  if (cond) console.log('PASS ' + name);
  else {
    failed += 1;
    console.log('FAIL ' + name + (detail ? ' — ' + detail : ''));
  }
}
function close(a, b, eps = 0.005) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
}

// Brian's Fidelity snapshot context: PANW Jan 8 2027 $460 put, 3 @ $30.64.
// Chain as he reported it: bid 29.00, ask 32.35, last 30.63.
const panwSide = { bid: 29, ask: 32.35, last: 30.63 };
const panwPos = { symbol: 'PANW', exp: '2027-01-08', type: 'put', strike: 460, qty: 3, avg: 30.64 };

const panw = positionValue(panwPos, panwSide);
assert('PANW long is marked at the bid, not mid or last', panw.mark === 29 && panw.basis === 'bid' && panw.basisLabel === 'Marked at bid', JSON.stringify(panw));
assert('PANW mid is still (29+32.35)/2 = 30.68 for display', close(panw.mid, 30.68), String(panw.mid));
assert('PANW bid/ask/last are preserved', panw.bid === 29 && panw.ask === 32.35 && panw.last === 30.63, JSON.stringify(panw));
assert('PANW cost is 3 × $30.64 × 100 = $9,192', close(panw.cost, 9192), String(panw.cost));
assert('PANW value at bid is 3 × $29 × 100 = $8,700', close(panw.value, 8700), String(panw.value));
assert('PANW G/L is -$492.00', close(panw.gl, -492), String(panw.gl));
assert('PANW G/L % is (29-30.64)/30.64 ≈ -5.35%', close(panw.glPct, ((29 - 30.64) / 30.64) * 100, 0.01), String(panw.glPct));
assert('Marking at mid 30.78 would have shown a misleading +$42 (the bug)', close(3 * 30.78 * 100 - 9192, 42), String(3 * 30.78 * 100 - 9192));

// Fidelity's live mark was lower than our delayed bid — we do not invent that number.
const fidValue = 8130;
assert('Fidelity $8,130 implies ~$27.10, below the delayed bid; we do not use that figure', close(fidValue / 300, 27.1), String(fidValue / 300));

const spySide = { bid: 19.41, ask: 19.88, last: 19.87 };
const spyPos = { symbol: 'SPY', exp: '2027-01-15', type: 'put', strike: 735, qty: 7, avg: 13.37 };
const spy = positionValue(spyPos, spySide);
assert('SPY long is marked at the bid 19.41', spy.mark === 19.41 && spy.basis === 'bid', JSON.stringify(spy));
assert('SPY mid is 19.65', close(spy.mid, 19.65), String(spy.mid));
assert('SPY cost is 7 × $13.37 × 100 = $9,359', close(spy.cost, 9359), String(spy.cost));
assert('SPY value at bid is 7 × $19.41 × 100 = $13,587', close(spy.value, 13587), String(spy.value));
assert('SPY G/L is $4,228.00', close(spy.gl, 4228), String(spy.gl));
assert('SPY G/L % is (19.41-13.37)/13.37 ≈ +45.18%', close(spy.glPct, ((19.41 - 13.37) / 13.37) * 100, 0.01), String(spy.glPct));

const shortPanw = positionValue({ ...panwPos, qty: -3 }, panwSide);
assert('Short PANW is marked at the ask 32.35', shortPanw.mark === 32.35 && shortPanw.basis === 'ask' && shortPanw.basisLabel === 'Marked at ask', JSON.stringify(shortPanw));
assert('Short PANW value is -3 × $32.35 × 100 = -$9,705', close(shortPanw.value, -9705), String(shortPanw.value));
assert('Short PANW cost is -$9,192', close(shortPanw.cost, -9192), String(shortPanw.cost));
assert('Short PANW G/L is conservative (a loss of $513)', close(shortPanw.gl, -513), String(shortPanw.gl));
assert('Short marked at the bid would have been an optimistic gain — we do not do that',
  close((-3) * 29 * 100 - (-9192), 492) && shortPanw.gl < 0, '');

const noBid = conservativeMark({ bid: null, ask: 32.35, last: 30.63 }, 3);
assert('Long with no bid falls back to last and says so', noBid.mark === 30.63 && noBid.basis === 'last' && noBid.basisLabel === 'Marked at last (no bid)', JSON.stringify(noBid));

const noAsk = conservativeMark({ bid: 29, ask: null, last: 30.63 }, -3);
assert('Short with no ask falls back to last and says so', noAsk.mark === 30.63 && noAsk.basis === 'last' && noAsk.basisLabel === 'Marked at last (no ask)', JSON.stringify(noAsk));

const empty = conservativeMark({ bid: null, ask: null, last: null }, 3);
assert('No bid and no last → mark unavailable, mid unavailable', empty.mark == null && empty.basis == null && empty.mid == null, JSON.stringify(empty));

assert('Portfolio of two longs is labeled Marked at bid',
  portfolioBasisLabel([panw, spy]) === 'Marked at bid', portfolioBasisLabel([panw, spy]));
assert('Mixed long and short label mentions both',
  portfolioBasisLabel([panw, shortPanw]) === 'Longs at bid, shorts at ask', portfolioBasisLabel([panw, shortPanw]));
assert('markBasisLabel helpers', markBasisLabel('bid', 3) === 'Marked at bid' && markBasisLabel('ask', -1) === 'Marked at ask');
assert('midFromSide uses last when a one-sided quote has no pair', midFromSide({ bid: null, ask: 32.35, last: 30.63 }) === 30.63, String(midFromSide({ bid: null, ask: 32.35, last: 30.63 })));

if (failed) {
  console.error('\n' + failed + ' test(s) failed');
  process.exit(1);
}
console.log('\nAll position-mark tests passed');
