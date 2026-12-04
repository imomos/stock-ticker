import { parseTicketText, snapParsedToChain } from '../public/parse-ticket.js';
import assert from 'node:assert/strict';

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('PASS', name); }
  catch (err) { failed++; console.log('FAIL', name, err.message); }
}

test('OCC short with leading minus: -SPY270115P735', () => {
  const r = parseTicketText('-SPY270115P735');
  assert.equal(r.symbol, 'SPY');
  assert.equal(r.exp, '2027-01-15');
  assert.equal(r.type, 'put');
  assert.equal(r.strike, 735);
  assert.equal(r.price, null);
});

test('formal OCC SPY261215C00740000', () => {
  const r = parseTicketText('SPY261215C00740000');
  assert.equal(r.symbol, 'SPY');
  assert.equal(r.exp, '2026-12-15');
  assert.equal(r.type, 'call');
  assert.equal(r.strike, 740);
});

test('written: SPY JAN 15 2027 $735 PUT', () => {
  const r = parseTicketText('SPY JAN 15 2027 $735 PUT');
  assert.deepEqual([r.symbol, r.exp, r.strike, r.type], ['SPY', '2027-01-15', 735, 'put']);
});

test('written with comma: SPY Jan 15, 2027 $735 Put', () => {
  const r = parseTicketText('SPY Jan 15, 2027 $735 Put');
  assert.deepEqual([r.symbol, r.exp, r.strike, r.type], ['SPY', '2027-01-15', 735, 'put']);
});

test('numeric date: SPY 01/15/2027 735 P', () => {
  const r = parseTicketText('SPY 01/15/2027 735 P');
  assert.deepEqual([r.symbol, r.exp, r.strike, r.type], ['SPY', '2027-01-15', 735, 'put']);
});

test('month variant DEC 07 2026', () => {
  const r = parseTicketText('AAPL DEC 07 2026 $180 CALL');
  assert.deepEqual([r.symbol, r.exp, r.strike, r.type], ['AAPL', '2026-12-07', 180, 'call']);
});

test('Option headline Buy 13 + fields', () => {
  const r = parseTicketText('SPY\nOption · Buy · 13 · Jan 15, 2027 $735 Put');
  assert.equal(r.symbol, 'SPY');
  assert.equal(r.qty, 13);
  assert.equal(r.exp, '2027-01-15');
  assert.equal(r.strike, 735);
  assert.equal(r.type, 'put');
  assert.equal(r.action, null); // do not invent to-open
  assert.equal(r.side, 'buy');
  assert.ok(r.notes.some((n) => /to open/i.test(n)));
});

test('actions', () => {
  assert.equal(parseTicketText('Buy to open SPY JAN 15 2027 $735 PUT').action, 'buy_open');
  assert.equal(parseTicketText('SELL TO CLOSE\nQty 2').action, 'sell_close');
  assert.equal(parseTicketText('Buy to close').action, 'buy_close');
  assert.equal(parseTicketText('Sell to open').action, 'sell_open');
});

test('Qty 13 and Price $12.88 as labeled limit', () => {
  const r = parseTicketText('SPY JAN 15 2027 $735 PUT\nQty 13\nLimit $12.88');
  assert.equal(r.qty, 13);
  assert.equal(r.price, 12.88);
});

test('labeled Price $12.88', () => {
  assert.equal(parseTicketText('Price $12.88').price, 12.88);
});

test("Brian positions screen: qty from Contracts owned, no silent limit", () => {
  const r = parseTicketText(`
    -SPY270115P735
    $12.83 -$0.69 (-5.10%)
    Details
    Total value $8,918.00
    Contracts owned 7
    Average cost $13.37
    Total gain/loss -$441.64 (-4.72%)
    Purchase history
    Dec-03-2026  2  $12.86
    Dec-03-2026  5  $13.58
  `);
  assert.equal(r.symbol, 'SPY');
  assert.equal(r.exp, '2027-01-15');
  assert.equal(r.type, 'put');
  assert.equal(r.strike, 735);
  assert.equal(r.qty, 7);
  assert.equal(r.action, null);
  assert.equal(r.price, null);
  assert.equal(r.extras.last, 12.83);
  assert.equal(r.extras.averageCost, 13.37);
  assert.equal(r.extras.totalValue, 8918);
});

test('does not treat As of date as expiration', () => {
  const r = parseTicketText('As of Dec-03-2026 5:07 p.m. ET\n-SPY270115P735');
  assert.equal(r.exp, '2027-01-15');
});

test('snap expiration and strike to nearest listed', () => {
  const parsed = parseTicketText('NVDA JAN 16 2027 $150 CALL');
  const snapped = snapParsedToChain(parsed, {
    expirations: ['2027-01-15', '2027-01-22'],
    strikes: [145, 152.5],
  });
  assert.equal(snapped.exp, '2027-01-15');
  assert.equal(snapped.snappedExp, '2027-01-15');
  assert.equal(snapped.strike, 152.5);
  assert.equal(snapped.snappedStrike, 152.5);
  assert.ok(snapped.notes.some((n) => /2027-01-16 is not in the listed chain/i.test(n)));
  assert.ok(snapped.notes.some((n) => /Strike 150 is not in the listed chain/i.test(n)));
});

test('exact chain match does not snap', () => {
  const parsed = parseTicketText('SPY JAN 15 2027 $735 PUT');
  const snapped = snapParsedToChain(parsed, { expirations: ['2027-01-15'], strikes: [735] });
  assert.equal(snapped.snappedExp, null);
  assert.equal(snapped.snappedStrike, null);
  assert.equal(snapped.exp, '2027-01-15');
});

test('OCR variant with + separators and labeled fields', () => {
  const r = parseTicketText(`SPY
SPDR S&P 500 ETF Trust
Option + Buy + 13 : Jan 15, 2027 $735 Put
Buy to open
Quantity 13
Expiration Jan 15, 2027
Strike 735.00
Put
Price $12.88`);
  assert.equal(r.symbol, 'SPY');
  assert.equal(r.action, 'buy_open');
  assert.equal(r.qty, 13);
  assert.equal(r.exp, '2027-01-15');
  assert.equal(r.strike, 735);
  assert.equal(r.type, 'put');
  assert.equal(r.price, 12.88);
});

test('empty input does not invent values', () => {
  const r = parseTicketText('');
  assert.equal(r.symbol, null);
  assert.equal(r.qty, null);
  assert.equal(r.price, null);
  assert.ok(r.notes.length);
});

test('Average cost is not a labeled Price', () => {
  const r = parseTicketText('Average cost $13.37\nLast $12.83');
  assert.equal(r.price, null);
  assert.equal(r.extras.averageCost, 13.37);
});

if (failed) {
  console.log('\n' + failed + ' failed');
  process.exit(1);
}
console.log('\nAll parser tests passed');
