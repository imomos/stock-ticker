// Options practice ticket. PAPER ONLY: nothing here talks to a broker or places a real order.
(() => {
  const PAPER_KEY = 'ticker-paper-v1';
  const START_CASH = 10000;
  const NO_OPTIONS = new Set(['CL=F', 'BTC-USD', '^TNX']);
  const ACTIONS = [
    ['buy_open', 'Buy to open'], ['buy_close', 'Buy to close'],
    ['sell_open', 'Sell to open'], ['sell_close', 'Sell to close'],
  ];
  const ORDER_TYPES = [
    ['market', 'Market'], ['limit', 'Limit'], ['stop', 'Stop Loss'], ['stop_limit', 'Stop Limit'],
    ['trail', 'Trailing Stop ($)'], ['trail_limit', 'Trailing Stop Limit ($)'],
  ];
  const root = document.getElementById('trade');
  const sheetWrap = document.getElementById('tsheet');
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const money = (n, d = 2) => (n == null || Number.isNaN(n) ? 'unavailable' : (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const px = (n) => (n == null ? 'unavailable' : '$' + n.toFixed(2));
  const dir = (n) => (n == null || n === 0 ? 'flat' : n > 0 ? 'up' : 'down');
  const sgn = (n, d = 2) => (n == null ? '—' : (n > 0 ? '+' : '') + n.toFixed(d));
  const ptNow = () => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true }).format(new Date()) + ' PT';

  // ---------- paper account ----------
  function loadPaper() {
    try {
      const p = JSON.parse(localStorage.getItem(PAPER_KEY));
      if (p && typeof p.cash === 'number' && Array.isArray(p.positions)) return { orders: [], realized: 0, ...p };
    } catch { /* fall through */ }
    return { cash: START_CASH, realized: 0, positions: [], orders: [], created: new Date().toISOString() };
  }
  let paper = loadPaper();
  const savePaper = () => localStorage.setItem(PAPER_KEY, JSON.stringify(paper));
  const collateral = () => paper.positions.filter((p) => p.qty < 0).reduce((s, p) => s + p.strike * 100 * Math.abs(p.qty), 0);
  const buyingPower = () => paper.cash - collateral();
  const posId = (sym, exp, strike, type) => `${sym}|${exp}|${strike}|${type}`;
  const contractLabel = (o) => `${o.symbol} ${fmtExp(o.exp)} $${Number(o.strike).toFixed(2)} ${o.type === 'call' ? 'Call' : 'Put'}`;
  function fmtExp(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
  }

  // ---------- ticket state ----------
  const S = {
    symbol: 'SPY', quote: null, exps: null, expsErr: null, chain: null, chainErr: null,
    action: 'buy_open', qty: 1, exp: null, strike: null, type: 'put',
    orderType: 'limit', price: '', stopPrice: '', trail: '', tif: 'day',
    priceTouched: false, loading: false, pollTimer: null, msg: '', msgKind: '',
  };

  const side = () => {
    const row = S.chain?.strikes?.find((r) => r.strike === Number(S.strike));
    return row ? row[S.type] : null;
  };
  const isBuy = () => S.action.startsWith('buy');
  const mid = (s) => (s && s.bid != null && s.ask != null ? Math.round(((s.bid + s.ask) / 2) * 100) / 100 : null);
  function effectivePrice() {
    const s = side();
    if (S.orderType === 'market') return s ? (isBuy() ? s.ask : s.bid) : null;
    const n = parseFloat(S.price);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  const qtyN = () => { const n = Number(S.qty); return Number.isInteger(n) && n > 0 ? n : 0; };

  // ---------- data ----------
  async function getJson(url) {
    const r = await fetch(url, { cache: 'no-store' });
    return r.json();
  }
  async function loadQuote() {
    try {
      const d = await getJson('/api/quotes?symbols=' + encodeURIComponent(S.symbol));
      S.quote = d.quotes?.[0] || null;
    } catch { S.quote = null; }
    paintHead();
  }
  async function loadSymbol(sym) {
    S.symbol = sym; S.exps = null; S.expsErr = null; S.chain = null; S.chainErr = null; S.exp = null; S.strike = null; S.quote = null;
    S.loading = true; render();
    loadQuote();
    if (NO_OPTIONS.has(sym)) { S.expsErr = 'unavailable — this instrument has no listed options.'; S.loading = false; render(); return; }
    try {
      const d = await getJson('/api/options/expirations?symbol=' + encodeURIComponent(sym));
      if (!d.ok) { S.expsErr = 'unavailable — no option chain returned for ' + sym + '.'; }
      else { S.exps = d; }
    } catch { S.expsErr = 'unavailable — could not reach the option-chain source.'; }
    if (S.exps) {
      const want = S.pending?.exp;
      const pick = (want && S.exps.expirations.find((e) => e.date === want)) || pickDefaultExp(S.exps.expirations);
      S.exp = pick?.date || null;
      await loadChain(true);
    }
    S.loading = false; render();
  }
  function pickDefaultExp(list) {
    // ~ 30+ days out if available, else the last one.
    const target = Date.now() + 30 * 86400000;
    return list.find((e) => Date.parse(e.date) >= target) || list[list.length - 1];
  }
  async function loadChain(initial) {
    if (!S.exp) return;
    S.chainErr = null;
    try {
      const d = await getJson(`/api/options/chain?symbol=${encodeURIComponent(S.symbol)}&exp=${S.exp}`);
      if (!d.ok) { S.chain = null; S.chainErr = 'unavailable — no strikes returned for this expiration.'; }
      else S.chain = d;
    } catch { S.chain = null; S.chainErr = 'unavailable — could not reach the option-chain source.'; }
    if (S.chain) {
      const want = S.pending?.strike;
      const strikes = S.chain.strikes.map((r) => r.strike);
      if (want != null && strikes.includes(want)) S.strike = want;
      else if (S.strike == null || !strikes.includes(Number(S.strike))) {
        const ref = S.quote?.price ?? S.chain.underlying?.last ?? strikes[Math.floor(strikes.length / 2)];
        S.strike = strikes.reduce((b, k) => (Math.abs(k - ref) < Math.abs(b - ref) ? k : b), strikes[0]);
      }
      if (S.pending) { S.pending = null; }
      if (initial || !S.priceTouched) autoPrice();
    }
  }
  function autoPrice() {
    const s = side();
    const m = mid(s);
    S.price = m != null ? m.toFixed(2) : '';
  }
  function startPoll() {
    stopPoll();
    S.pollTimer = setInterval(async () => {
      if (root.hidden) return;
      await loadQuote();
      if (S.exp && !S.loading) {
        const prev = side();
        const before = prev ? `${prev.bid}|${prev.ask}` : '';
        await loadChain(false);
        const cur = side();
        if ((cur ? `${cur.bid}|${cur.ask}` : '') !== before) { paintQuoteStrip(); paintFooter(); }
      }
    }, 8000);
  }
  function stopPoll() { clearInterval(S.pollTimer); S.pollTimer = null; }

  // ---------- rendering ----------
  function headerSummary() {
    const verb = S.action.startsWith('buy') ? 'Buy' : 'Sell';
    const strike = S.strike != null ? '$' + Number(S.strike) : '—';
    return `Option · ${verb} · ${qtyN() || '—'} · ${S.exp ? fmtExp(S.exp) : '—'} ${strike} ${S.type === 'call' ? 'Call' : 'Put'}`;
  }
  function paintHead() {
    const el = document.getElementById('t-head');
    if (!el) return;
    const q = S.quote;
    if (!q || !q.ok) { el.innerHTML = `<div class="t-sym">${esc(S.symbol)}</div><div class="t-px na">${q ? 'unavailable' : 'loading…'}</div>`; return; }
    const d = dir(q.change);
    const ext = q.ext && q.ext.price != null
      ? `<div class="t-ext ${dir(q.ext.change)}"><b>${q.ext.kind}</b> ${money(q.ext.price)} ${q.ext.change != null ? sgn(q.ext.change) + ' (' + sgn(q.ext.changePct) + '%)' : ''} · ${esc(q.ext.asOfLabel || '')}</div>` : '';
    el.innerHTML = `<div class="t-row"><div><div class="t-sym">${esc(q.symbol)}</div><div class="t-name">${esc(q.name || '')}</div></div>
      <div class="t-right"><div class="t-px ${d}">${money(q.price)}</div><div class="t-chg ${d}">${sgn(q.change)} (${sgn(q.changePct)}%)</div></div></div>${ext}
      <div class="t-fresh">${esc(freshnessLabel(q))}</div>`;
  }
  function paintAccount() {
    const el = document.getElementById('t-acct');
    if (!el) return;
    el.innerHTML = `<div><span>PRACTICE CASH</span><b>${money(paper.cash)}</b></div>
      <div><span>BUYING POWER</span><b>${money(buyingPower())}</b></div>
      <div><span>POSITIONS</span><b>${paper.positions.length}</b></div>`;
  }
  function paintSummary() {
    const el = document.getElementById('t-summary');
    if (el) el.textContent = headerSummary();
  }
  function paintQuoteStrip() {
    const el = document.getElementById('t-quote');
    if (!el) return;
    const s = side();
    if (!S.chain || !s) { el.innerHTML = `<span class="t-un">Bid / Mid / Ask: unavailable</span>`; return; }
    const m = mid(s);
    const b = (k, label, v) => `<button type="button" class="qchip ${v == null ? 'na' : ''}" data-fill="${k}" ${v == null ? 'disabled' : ''}>${label}: ${v == null ? 'unavailable' : px(v)}</button>`;
    el.innerHTML = `${b('bid', 'Bid', s.bid)}${b('mid', 'Mid', m)}${b('ask', 'Ask', s.ask)}
      <div class="t-meta">Last ${s.last != null ? px(s.last) : 'unavailable'} · Vol ${s.volume ?? '—'} · Open int ${s.openInterest ?? '—'}</div>`;
  }
  function paintFooter() {
    const el = document.getElementById('t-foot-val');
    const lbl = document.getElementById('t-foot-lbl');
    if (!el) return;
    const p = effectivePrice();
    const q = qtyN();
    lbl.textContent = isBuy() ? 'Estimated value' : 'Estimated proceeds';
    el.textContent = p != null && q ? money(q * p * 100) : (S.orderType === 'market' && !side() ? 'unavailable' : '$0.00');
    const asof = document.getElementById('t-asof');
    if (asof) {
      const fa = S.chain ? `${S.chain.fetchedAtLabel} · ${S.chain.source} · DELAYED` : 'unavailable';
      asof.textContent = 'As of ' + fa;
    }
  }
  function opts(list, cur) { return list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`).join(''); }

  function render() {
    if (root.hidden) return;
    const noOpt = S.expsErr;
    const expList = S.exps?.expirations || [];
    const strikes = S.chain?.strikes || [];
    const otLabel = ORDER_TYPES.find((o) => o[0] === S.orderType)[1];
    const actLabel = ACTIONS.find((a) => a[0] === S.action)[1];
    const needStop = ['stop', 'stop_limit'].includes(S.orderType);
    const needTrail = ['trail', 'trail_limit'].includes(S.orderType);
    const needLimit = ['limit', 'stop_limit', 'trail_limit'].includes(S.orderType);
    root.innerHTML = `
    <div class="t-panel" role="dialog" aria-modal="true" aria-label="Practice options trade ticket">
      <div class="t-top"><button type="button" class="icon-btn" id="t-close" aria-label="Close">✕</button><div class="t-title">Trade</div><span class="t-badge">PRACTICE</span></div>
      <div class="t-scroll">
        <div class="t-banner">PRACTICE ONLY — paper money. No real orders. No brokerage connection.</div>
        <form id="t-symform" class="t-symform" autocomplete="off"><input id="t-symin" list="t-syms" value="${esc(S.symbol)}" maxlength="6" autocapitalize="characters" aria-label="Symbol"><datalist id="t-syms">${(window.__symbols ? window.__symbols() : []).filter((x) => !NO_OPTIONS.has(x)).map((x) => `<option value="${esc(x)}">`).join('')}</datalist><button type="submit">LOAD</button><button type="button" id="t-upload">UPLOAD SCREENSHOT</button><input id="t-file" type="file" accept="image/*" hidden></form>
        <div id="t-head" class="t-headbox"></div>
        <div id="t-acct" class="t-acct"></div>
        <div class="t-sec"><span class="t-lab">Strategy</span><select id="t-strategy" class="t-sel small"><option>Calls / Puts</option></select></div>
        <div class="t-box">
          <div class="t-boxhead"><span id="t-summary">${esc(headerSummary())}</span></div>
          ${noOpt ? `<div class="t-un pad">${esc(noOpt)}</div>` : S.loading && !S.exps ? '<div class="t-un pad">Loading option chain…</div>' : `
          <div class="t-grid">
            <div class="fld"><label>Action</label><button type="button" class="t-sel btnsel" id="t-action">${esc(actLabel)}<i>▾</i></button></div>
            <div class="fld"><label for="t-qty">Quantity</label><input id="t-qty" type="number" inputmode="numeric" min="1" step="1" value="${esc(S.qty)}"></div>
            <div class="fld"><label for="t-exp">Expiration</label><select id="t-exp" class="t-sel">${expList.map((e) => `<option value="${e.date}" ${e.date === S.exp ? 'selected' : ''}>${esc(e.label)}</option>`).join('')}</select></div>
            <div class="fld"><label for="t-strike">Strike</label><select id="t-strike" class="t-sel">${S.chainErr ? '<option>unavailable</option>' : strikes.map((r) => `<option value="${r.strike}" ${r.strike === Number(S.strike) ? 'selected' : ''}>${r.strike.toFixed(2)}</option>`).join('')}</select></div>
          </div>
          <div class="fld full"><label>Option type</label><div class="seg" id="t-type"><button type="button" data-type="call" class="${S.type === 'call' ? 'on' : ''}">Call</button><button type="button" data-type="put" class="${S.type === 'put' ? 'on' : ''}">Put</button></div></div>
          ${S.chainErr ? `<div class="t-un pad">${esc(S.chainErr)}</div>` : ''}
          <div id="t-quote" class="t-quote"></div>`}
        </div>
        ${noOpt ? '' : `
        <div class="t-sec2">
          <div class="t-grid">
            <div class="fld"><label>Order type</label><button type="button" class="t-sel btnsel" id="t-otype">${esc(otLabel)}<i>▾</i></button></div>
            <div class="fld"><label for="t-price">Price</label><input id="t-price" inputmode="decimal" value="${S.orderType === 'market' ? '' : esc(S.price)}" placeholder="${S.orderType === 'market' ? 'at market' : '0.00'}" ${S.orderType === 'market' || (!needLimit && S.orderType !== 'limit') ? 'disabled' : ''}></div>
            ${needStop ? `<div class="fld"><label for="t-stop">Stop price</label><input id="t-stop" inputmode="decimal" value="${esc(S.stopPrice)}"></div>` : ''}
            ${needTrail ? `<div class="fld"><label for="t-trail">Trail amount ($)</label><input id="t-trail" inputmode="decimal" value="${esc(S.trail)}"></div>` : ''}
            <div class="fld"><label for="t-tif">Time in force</label><select id="t-tif" class="t-sel">${opts([['day', 'Day'], ['gtc', 'Good till canceled']], S.tif)}</select></div>
            <div class="fld"><label>Type</label><div class="t-sel static">Practice cash</div></div>
          </div>
          <div class="t-asof" id="t-asof"></div>
          <div class="t-note">Quotes are delayed and shown as last published when the market is closed. Practice fills are simulated.</div>
        </div>`}
        <div id="t-msg" class="t-msg ${S.msgKind}">${esc(S.msg)}</div>
        <div class="t-holdings">
          <div class="t-lab">Practice positions</div>
          ${paper.positions.length ? paper.positions.map((p) => `<div class="hrow"><span>${esc(contractLabel(p))}</span><span class="${p.qty > 0 ? 'up' : 'down'}">${p.qty > 0 ? 'Long' : 'Short'} ${Math.abs(p.qty)} @ ${px(p.avg)}</span><button type="button" data-closepos="${esc(p.id)}">CLOSE</button></div>`).join('') : '<div class="t-un">None yet.</div>'}
          ${paper.orders.length ? `<div class="t-lab" style="margin-top:12px">Saved / working practice orders (not auto-filled)</div>` + paper.orders.map((o) => `<div class="hrow"><span>${esc(o.status.toUpperCase())} · ${esc(o.summary)}</span><button type="button" data-delorder="${esc(o.id)}">DELETE</button></div>`).join('') : ''}
          <div class="t-small"><button type="button" id="t-reset">Reset practice account</button> Realized P/L: <b class="${dir(paper.realized)}">${money(paper.realized)}</b></div>
        </div>
      </div>
      <div class="t-foot">
        <div class="t-est"><span id="t-foot-lbl">Estimated value</span><b id="t-foot-val">$0.00</b></div>
        <div class="t-btns"><button type="button" id="t-save">Save</button><button type="button" id="t-preview" class="primary">Preview</button></div>
      </div>
    </div>`;
    paintHead(); paintAccount(); paintQuoteStrip(); paintFooter();
  }

  // ---------- bottom sheets ----------
  function openSheet(html) { sheetWrap.innerHTML = `<div class="tsheet-back" data-sheetclose></div><div class="tsheet">${html}</div>`; sheetWrap.hidden = false; }
  function closeSheet() { sheetWrap.hidden = true; sheetWrap.innerHTML = ''; }
  function actionSheet() {
    const long = paper.positions;
    openSheet(`<div class="ts-head"><b>Action</b><button type="button" class="icon-btn" data-sheetclose>✕</button></div>
      ${ACTIONS.map(([v, l]) => `<button type="button" class="ts-item ${v === S.action ? 'on' : ''}" data-action="${v}">${l}${v === S.action ? '<i>✓</i>' : ''}</button>`).join('')}
      <div class="ts-sub">Close your positions</div>
      ${long.length ? long.map((p) => `<button type="button" class="ts-item" data-pos="${esc(p.id)}"><span>${esc(contractLabel(p).toUpperCase())}</span><em class="${p.qty > 0 ? 'up' : 'down'}">${p.qty > 0 ? '' : '-'}${Math.abs(p.qty)}</em></button>`).join('') : '<div class="ts-empty">No practice positions yet.</div>'}`);
  }
  function orderTypeSheet() {
    openSheet(`<div class="ts-head"><b>Order type</b><button type="button" class="icon-btn" data-sheetclose>✕</button></div>
      ${ORDER_TYPES.map(([v, l]) => `<button type="button" class="ts-item ${v === S.orderType ? 'on' : ''}" data-otype="${v}">${l}${v === S.orderType ? '<i>✓</i>' : ''}</button>`).join('')}`);
  }

  // ---------- preview / confirm ----------
  function validate() {
    const q = qtyN();
    const s = side();
    if (!S.exp || S.strike == null || !S.chain) return 'Option quote unavailable — cannot build an order.';
    if (!q) return 'Quantity must be a whole number of 1 or more.';
    if (!s) return 'Option quote unavailable.';
    if (S.orderType === 'market' && (isBuy() ? s.ask : s.bid) == null) return 'No ' + (isBuy() ? 'ask' : 'bid') + ' available for a market order.';
    if (S.orderType !== 'market') {
      const needLimit = ['limit', 'stop_limit', 'trail_limit'].includes(S.orderType);
      if (needLimit && !(parseFloat(S.price) > 0)) return 'Enter a limit price greater than 0.';
      if (['stop', 'stop_limit'].includes(S.orderType) && !(parseFloat(S.stopPrice) > 0)) return 'Enter a stop price.';
      if (['trail', 'trail_limit'].includes(S.orderType) && !(parseFloat(S.trail) > 0)) return 'Enter a trail amount.';
      if (S.orderType === 'stop' || S.orderType === 'trail') { /* price comes from trigger; estimate uses mid */ }
    }
    return null;
  }
  function estPrice() {
    const p = effectivePrice();
    if (p != null) return p;
    const s = side();
    return mid(s);
  }
  function fillDecision(price, s) {
    // Practice rule: market fills at ask/bid. A limit fills now (at your limit) if it is inside the bid-ask range or better.
    if (S.orderType === 'market') return { fill: true, price };
    if (S.orderType === 'limit') {
      if (s.bid == null || s.ask == null) return { fill: false, why: 'bid/ask unavailable' };
      const ok = isBuy() ? price >= s.bid : price <= s.ask;
      return ok ? { fill: true, price } : { fill: false, why: isBuy() ? 'limit is below the bid' : 'limit is above the ask' };
    }
    return { fill: false, why: 'stop / trailing orders are saved but not auto-triggered in practice mode' };
  }
  function buildOrder() {
    const s = side(); const p = estPrice(); const q = qtyN();
    const o = { symbol: S.symbol, exp: S.exp, strike: Number(S.strike), type: S.type, action: S.action, qty: q, orderType: S.orderType, price: p, stop: parseFloat(S.stopPrice) || null, trail: parseFloat(S.trail) || null, tif: S.tif };
    o.cost = q * p * 100;
    o.decision = fillDecision(p, s);
    return o;
  }
  function risk(o) {
    const prem = o.price; const k = o.strike; const call = o.type === 'call';
    if (o.action === 'buy_open') return { maxLoss: money(o.cost) + ' (premium paid)', maxGain: call ? 'Unlimited' : money((k - prem) * 100 * o.qty), be: money(call ? k + prem : k - prem) };
    if (o.action === 'sell_open') return { maxLoss: call ? 'Unlimited' : money((k - prem) * 100 * o.qty), maxGain: money(o.cost) + ' (premium received)', be: money(call ? k + prem : k - prem) };
    const pos = paper.positions.find((x) => x.id === posId(o.symbol, o.exp, o.strike, o.type));
    if (pos) { const pl = (pos.qty > 0 ? prem - pos.avg : pos.avg - prem) * 100 * o.qty; return { pl: money(pl), avg: px(pos.avg) }; }
    return { none: true };
  }
  function preview() {
    const err = validate();
    S.msg = err || ''; S.msgKind = err ? 'bad' : '';
    if (err) { render(); return; }
    const o = buildOrder();
    const r = risk(o);
    const buy = o.action.startsWith('buy');
    const rows = [
      ['Contract', contractLabel(o)], ['Action', ACTIONS.find((a) => a[0] === o.action)[1]], ['Quantity', o.qty],
      ['Order type', ORDER_TYPES.find((x) => x[0] === o.orderType)[1]], ['Price', px(o.price)], ['Time in force', o.tif === 'day' ? 'Day' : 'Good till canceled'],
      [buy ? 'Estimated cost' : 'Estimated proceeds', money(o.cost)],
    ];
    if (o.stop) rows.push(['Stop price', px(o.stop)]);
    if (o.trail) rows.push(['Trail amount', px(o.trail)]);
    if (r.maxLoss) rows.push(['Max loss', r.maxLoss], ['Max gain', r.maxGain], ['Breakeven', r.be]);
    if (r.pl) rows.push(['Est. P/L vs your entry (' + r.avg + ')', r.pl]);
    if (r.none) rows.push(['Note', 'No matching practice position — this will be rejected']);
    openSheet(`<div class="ts-head"><b>Order preview</b><button type="button" class="icon-btn" data-sheetclose>✕</button></div>
      <div class="pv-banner">PRACTICE ONLY · paper money · nothing is sent to a broker</div>
      <div class="pv">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>
      <div class="t-note">${o.decision.fill ? 'Practice fill: this order would fill immediately at ' + px(o.decision.price) + '.' : 'Not marketable: ' + esc(o.decision.why) + '. Confirming saves it as a working practice order (no cash moves).'}</div>
      <div class="t-btns pv-btns"><button type="button" data-sheetclose>Edit</button><button type="button" class="primary" id="t-confirm">Confirm practice order</button></div>`);
    S.previewOrder = o;
  }
  function confirmOrder() {
    const o = S.previewOrder; if (!o) return;
    const id = posId(o.symbol, o.exp, o.strike, o.type);
    const buy = o.action.startsWith('buy');
    const fail = (m) => { S.msg = m; S.msgKind = 'bad'; closeSheet(); render(); };
    if (!o.decision.fill) {
      paper.orders.push({ id: 'o' + Date.now(), status: 'working', summary: `${ACTIONS.find((a) => a[0] === o.action)[1]} ${o.qty} ${contractLabel(o)} ${o.orderType} @ ${px(o.price)}` });
      savePaper(); S.msg = 'Saved as a working practice order. It will not auto-fill.'; S.msgKind = 'ok'; closeSheet(); render(); return;
    }
    const pos = paper.positions.find((p) => p.id === id);
    const amount = o.qty * o.decision.price * 100;
    if (o.action === 'buy_open') {
      if (pos && pos.qty < 0) return fail('You hold a short position in this contract — use Buy to close.');
      if (amount > buyingPower() + 1e-9) return fail(`Not enough practice buying power (${money(buyingPower())}).`);
      paper.cash -= amount;
      if (pos) { pos.avg = (pos.avg * pos.qty + o.decision.price * o.qty) / (pos.qty + o.qty); pos.qty += o.qty; }
      else paper.positions.push({ id, symbol: o.symbol, exp: o.exp, strike: o.strike, type: o.type, qty: o.qty, avg: o.decision.price, openedAt: new Date().toISOString() });
    } else if (o.action === 'sell_close') {
      if (!pos || pos.qty <= 0) return fail('No long practice position in this contract to sell.');
      if (o.qty > pos.qty) return fail(`You only hold ${pos.qty} of this contract.`);
      paper.cash += amount; paper.realized += (o.decision.price - pos.avg) * o.qty * 100;
      pos.qty -= o.qty;
    } else if (o.action === 'sell_open') {
      if (pos && pos.qty > 0) return fail('You hold a long position in this contract — use Sell to close.');
      const need = o.strike * 100 * o.qty;
      if (need > buyingPower() + amount + 1e-9) return fail(`Not enough practice buying power to cover ${money(need)} of collateral.`);
      paper.cash += amount;
      if (pos) { pos.avg = (pos.avg * -pos.qty + o.decision.price * o.qty) / (-pos.qty + o.qty); pos.qty -= o.qty; }
      else paper.positions.push({ id, symbol: o.symbol, exp: o.exp, strike: o.strike, type: o.type, qty: -o.qty, avg: o.decision.price, openedAt: new Date().toISOString() });
    } else if (o.action === 'buy_close') {
      if (!pos || pos.qty >= 0) return fail('No short practice position in this contract to buy back.');
      if (o.qty > -pos.qty) return fail(`You are only short ${-pos.qty} of this contract.`);
      if (amount > paper.cash + 1e-9) return fail('Not enough practice cash.');
      paper.cash -= amount; paper.realized += (pos.avg - o.decision.price) * o.qty * 100;
      pos.qty += o.qty;
    }
    paper.positions = paper.positions.filter((p) => p.qty !== 0);
    savePaper();
    S.msg = `Practice order filled: ${ACTIONS.find((a) => a[0] === o.action)[1]} ${o.qty} ${contractLabel(o)} @ ${px(o.decision.price)}. (Paper only.)`;
    S.msgKind = 'ok'; closeSheet(); render();
  }
  function saveDraft() {
    const err = validate();
    if (err) { S.msg = err; S.msgKind = 'bad'; render(); return; }
    const o = buildOrder();
    paper.orders.push({ id: 'o' + Date.now(), status: 'saved', summary: `${ACTIONS.find((a) => a[0] === o.action)[1]} ${o.qty} ${contractLabel(o)} ${o.orderType} @ ${px(o.price)}` });
    savePaper(); S.msg = 'Draft saved (practice).'; S.msgKind = 'ok'; render();
  }

  // ---------- events ----------
  root.addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.id === 't-close') return closeTrade();
    if (t.id === 't-upload') { document.getElementById('t-file').click(); return; }
    if (t.id === 't-action') return actionSheet();
    if (t.id === 't-otype') return orderTypeSheet();
    if (t.id === 't-preview') return preview();
    if (t.id === 't-save') return saveDraft();
    if (t.id === 't-reset') { if (confirm('Reset the practice account to $10,000 and clear positions?')) { paper = { cash: START_CASH, realized: 0, positions: [], orders: [], created: new Date().toISOString() }; savePaper(); S.msg = ''; render(); } return; }
    if (t.dataset.type) { S.type = t.dataset.type; if (!S.priceTouched) autoPrice(); render(); return; }
    if (t.dataset.fill) {
      const s = side(); const v = t.dataset.fill === 'mid' ? mid(s) : s?.[t.dataset.fill];
      if (v != null) { if (S.orderType === 'market') S.orderType = 'limit'; S.price = v.toFixed(2); S.priceTouched = true; render(); }
      return;
    }
    if (t.dataset.closepos) return pickPosition(t.dataset.closepos);
    if (t.dataset.delorder) { paper.orders = paper.orders.filter((o) => o.id !== t.dataset.delorder); savePaper(); render(); }
  });
  root.addEventListener('change', async (e) => {
    const id = e.target.id;
    if (id === 't-file') { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) handleScreenshot(f); return; }
    if (id === 't-exp') { S.exp = e.target.value; S.chain = null; S.priceTouched = false; await loadChain(true); render(); }
    else if (id === 't-strike') { S.strike = Number(e.target.value); if (!S.priceTouched) autoPrice(); render(); }
    else if (id === 't-tif') S.tif = e.target.value;
  });
  root.addEventListener('input', (e) => {
    const id = e.target.id;
    if (id === 't-qty') { S.qty = e.target.value; paintSummary(); paintFooter(); }
    else if (id === 't-price') { S.price = e.target.value; S.priceTouched = true; paintFooter(); }
    else if (id === 't-stop') S.stopPrice = e.target.value;
    else if (id === 't-trail') S.trail = e.target.value;
  });
  root.addEventListener('submit', (e) => {
    if (e.target.id !== 't-symform') return;
    e.preventDefault();
    const v = document.getElementById('t-symin').value.trim().toUpperCase();
    if (/^[A-Z0-9.^=-]{1,10}$/.test(v)) { S.priceTouched = false; S.msg = ''; loadSymbol(v); }
  });
  sheetWrap.addEventListener('click', async (e) => {
    if (e.target.closest('[data-sheetclose]')) return closeSheet();
    const a = e.target.closest('[data-action]');
    if (a) { S.action = a.dataset.action; closeSheet(); render(); return; }
    const o = e.target.closest('[data-otype]');
    if (o) { S.orderType = o.dataset.otype; if (S.orderType === 'market') { /* price derived */ } else if (!S.price) autoPrice(); closeSheet(); render(); return; }
    const p = e.target.closest('[data-pos]');
    if (p) { closeSheet(); pickPosition(p.dataset.pos); return; }
    if (e.target.id === 't-confirm') confirmOrder();
  });
  async function pickPosition(id) {
    const p = paper.positions.find((x) => x.id === id); if (!p) return;
    S.action = p.qty > 0 ? 'sell_close' : 'buy_close';
    S.qty = Math.abs(p.qty); S.type = p.type; S.priceTouched = false; S.msg = '';
    S.pending = { exp: p.exp, strike: p.strike };
    if (p.symbol !== S.symbol) { await loadSymbol(p.symbol); }
    else {
      const has = S.exps?.expirations.some((e) => e.date === p.exp);
      if (has) { S.exp = p.exp; S.strike = p.strike; await loadChain(true); S.pending = null; }
      else { S.pending = null; S.msg = 'That contract’s expiration is no longer listed — quote unavailable.'; S.msgKind = 'bad'; }
      render();
    }
  }

  // ---------- open / close ----------
  async function openTrade(sym) {
    root.hidden = false; document.body.classList.add('t-open');
    paper = loadPaper();
    const s = (sym || S.symbol || 'SPY').toUpperCase();
    S.msg = ''; S.priceTouched = false; S.action = 'buy_open'; S.pending = null;
    startPoll();
    await loadSymbol(s);
  }
  function closeTrade() { root.hidden = true; closeSheet(); stopPoll(); document.body.classList.remove('t-open'); }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !root.hidden) { if (!sheetWrap.hidden) closeSheet(); else closeTrade(); } });

  document.getElementById('trade-btn').addEventListener('click', () => openTrade(NO_OPTIONS.has(window.__currentSymbol?.()) ? 'SPY' : 'SPY'));
  document.getElementById('sheet-trade').addEventListener('click', () => {
    const sym = window.__openSymbol ? window.__openSymbol() : 'SPY';
    document.getElementById('sheet-close').click();
    openTrade(sym && !NO_OPTIONS.has(sym) ? sym : 'SPY');
  });
  window.openTrade = openTrade;
  window.__tradeState = S; window.__paper = () => paper;


  // ---------- screenshot upload (on-device OCR, never sent to the server) ----------
  const readWrap = document.getElementById('tread');
  function closeRead() { if (readWrap) { readWrap.hidden = true; readWrap.innerHTML = ''; } }
  function fieldOrBlank(v) { return v == null || v === '' ? '' : String(v); }
  function actionOptions(cur) {
    const items = [['', '(not read)'], ...ACTIONS];
    return items.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(cur || '') ? 'selected' : ''}>${esc(l)}</option>`).join('');
  }
  function posBtnLabel(p, extras) {
    const qty = p.qty != null ? p.qty : '—';
    const exp = p.exp ? fmtExp(p.exp) : '—';
    const strike = p.strike != null ? '$' + p.strike : '—';
    const typ = p.type === 'call' ? 'Call' : p.type === 'put' ? 'Put' : 'option';
    const avg = extras && extras.averageCost != null ? '$' + Number(extras.averageCost).toFixed(2) : 'avg cost';
    const sym = p.symbol || 'this contract';
    return 'Add ' + qty + ' × ' + sym + ' ' + exp + ' ' + strike + ' ' + typ + ' @ ' + avg + ' to Your Positions';
  }
  function showReadStatus(msg, kind) {
    closeRead();
    readWrap.hidden = false;
    readWrap.innerHTML = `<div class="tsheet-back" data-readclose></div><div class="tsheet tread">
      <div class="ts-head"><b>Upload screenshot</b><button type="button" class="icon-btn" data-readclose>✕</button></div>
      <p class="t-note">The image is read in this browser. It is not uploaded to a server.</p>
      <p class="t-msg ${kind || ''}" id="t-read-status">${esc(msg)}</p>
    </div>`;
  }
  function showReadResult(parsed, rawText) {
    const p = parsed;
    readWrap.hidden = false;
    const extras = p.extras || {};
    const extraRows = [];
    if (extras.last != null) extraRows.push(['Last / mark', extras.last, 'last']);
    if (extras.averageCost != null) extraRows.push(['Average cost', extras.averageCost, 'avg']);
    if (extras.totalValue != null) extraRows.push(['Total value', extras.totalValue, null]);
    readWrap.innerHTML = `<div class="tsheet-back" data-readclose></div><div class="tsheet tread">
      <div class="ts-head"><b>Here's what I read</b><button type="button" class="icon-btn" data-readclose>✕</button></div>
      <p class="t-note">Check these before applying. Unread fields were left blank. The screenshot stayed on this device.</p>
      ${p.notes.length ? `<ul class="t-read-notes">${p.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
      <div class="t-read-grid">
        <div class="fld"><label for="r-symbol">Symbol</label><input id="r-symbol" value="${esc(fieldOrBlank(p.symbol))}" autocapitalize="characters"></div>
        <div class="fld"><label for="r-action">Action</label><select id="r-action" class="t-sel">${actionOptions(p.action)}</select></div>
        <div class="fld"><label for="r-qty">Quantity</label><input id="r-qty" inputmode="numeric" value="${esc(fieldOrBlank(p.qty))}"></div>
        <div class="fld"><label for="r-exp">Expiration</label><input id="r-exp" placeholder="YYYY-MM-DD" value="${esc(fieldOrBlank(p.exp))}"></div>
        <div class="fld"><label for="r-strike">Strike</label><input id="r-strike" inputmode="decimal" value="${esc(fieldOrBlank(p.strike))}"></div>
        <div class="fld"><label for="r-type">Call / Put</label><select id="r-type" class="t-sel">
          <option value="" ${!p.type ? 'selected' : ''}>(not read)</option>
          <option value="call" ${p.type === 'call' ? 'selected' : ''}>Call</option>
          <option value="put" ${p.type === 'put' ? 'selected' : ''}>Put</option>
        </select></div>
        <div class="fld full"><label for="r-price">Price (only applied if you enter one)</label><input id="r-price" inputmode="decimal" placeholder="leave blank if not sure" value="${esc(fieldOrBlank(p.price))}"></div>
      </div>
      ${extraRows.length ? `<div class="t-read-extras"><div class="t-lab">Also read — not used as the order price unless you tap Use</div>${extraRows.map(([l,v,use]) => `<div class="t-extra-row"><span>${esc(l)}</span><b>${typeof v === 'number' ? '$' + v.toFixed(2) : esc(v)}</b>${use ? `<button type="button" data-useprice="${v}">Use as price</button>` : ''}</div>`).join('')}</div>` : ''}
      <div class="fld full"><label for="r-avg">Average cost (for Your Positions — uses Average cost, not last mark)</label><input id="r-avg" inputmode="decimal" value="${esc(fieldOrBlank(extras.averageCost))}"></div>
      <details class="t-raw"><summary>Raw text</summary><pre>${esc(rawText || p.raw || '')}</pre></details>
      <div class="t-btns pv-btns t-pos-btns">
        <button type="button" data-readclose>Cancel</button>
        <button type="button" class="primary" id="r-apply">Apply to practice ticket</button>
        <button type="button" class="primary" id="r-add-position">${esc(posBtnLabel(p, extras))}</button>
      </div>
    </div>`;
  }
  async function handleScreenshot(file) {
    showReadStatus('Reading screenshot in this browser. Nothing is uploaded.', '');
    try {
      if (typeof readTicketImage !== 'function') throw new Error('The on-device reader is not available.');
      const { text } = await readTicketImage(file, (msg) => {
        const el = document.getElementById('t-read-status');
        if (el) el.textContent = msg;
        else showReadStatus(msg, '');
      });
      if (typeof parseTicketText !== 'function') throw new Error('The screenshot parser is not available.');
      const parsed = parseTicketText(text);
      showReadResult(parsed, text);
    } catch (err) {
      showReadStatus((err && err.message) || 'Could not read that screenshot.', 'bad');
    }
  }
  function draftFromPanel() {
    const val = (id) => (document.getElementById(id)?.value || '').trim();
    const qty = val('r-qty');
    const strike = val('r-strike');
    const price = val('r-price');
    return {
      symbol: val('r-symbol').toUpperCase(),
      action: val('r-action') || null,
      qty: qty === '' ? null : Number(qty),
      exp: val('r-exp') || null,
      strike: strike === '' ? null : Number(strike),
      type: val('r-type') || null,
      price: price === '' ? null : Number(price),
    };
  }
  async function applyRead() {
    const draft = draftFromPanel();
    if (!draft.symbol) { S.msg = 'Enter a symbol before applying.'; S.msgKind = 'bad'; closeRead(); render(); return; }
    closeRead();
    S.msg = '';
    S.priceTouched = draft.price != null && Number.isFinite(draft.price);
    S.pending = { exp: draft.exp, strike: draft.strike };
    await loadSymbol(draft.symbol);
    const snapped = (typeof snapParsedToChain === 'function' ? snapParsedToChain : (x) => x)({
      exp: draft.exp, strike: draft.strike, notes: [],
    }, { expirations: S.exps?.expirations || [], strikes: S.chain?.strikes || [] });
    if (snapped.exp && snapped.exp !== S.exp) {
      S.exp = snapped.exp;
      S.pending = { exp: snapped.exp, strike: snapped.strike ?? draft.strike };
      await loadChain(true);
    }
    if (snapped.strike != null) S.strike = snapped.strike;
    if (draft.action) S.action = draft.action;
    if (draft.qty && draft.qty > 0) S.qty = draft.qty;
    if (draft.type === 'call' || draft.type === 'put') S.type = draft.type;
    if (draft.price != null && Number.isFinite(draft.price)) {
      S.price = draft.price.toFixed(2);
      S.priceTouched = true;
    } else if (!S.priceTouched) {
      autoPrice();
    }
    const bits = [];
    if (snapped.notes?.length) bits.push(...snapped.notes);
    else bits.push('Filled from the screenshot. This is still a practice ticket.');
    if (draft.price == null) bits.push('No order price was applied from the screenshot; the ticket is using the current mid if one is available.');
    S.msg = bits.join(' ');
    S.msgKind = snapped.snappedExp || snapped.snappedStrike ? 'warn' : 'ok';
    render();
  }
  readWrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-readclose]')) { closeRead(); return; }
    const use = e.target.closest('[data-useprice]');
    if (use) {
      const inp = document.getElementById('r-price');
      if (inp) inp.value = Number(use.dataset.useprice).toFixed(2);
      return;
    }
    if (e.target.id === 'r-apply') applyRead();
    if (e.target.id === 'r-add-position') addReadToPositions();
  });

  function addReadToPositions() {
    const draft = draftFromPanel();
    const avgRaw = (document.getElementById('r-avg')?.value || '').trim();
    const avg = avgRaw === '' ? null : Number(avgRaw);
    if (typeof window.addTrackedPosition !== 'function') {
      S.msg = 'Your Positions is not available.';
      S.msgKind = 'bad';
      render();
      return;
    }
    const res = window.addTrackedPosition({
      symbol: draft.symbol,
      exp: draft.exp,
      strike: draft.strike,
      type: draft.type,
      qty: draft.qty,
      avg,
    });
    if (!res.ok) {
      const notes = document.querySelector('.t-read-notes') || (() => {
        const ul = document.createElement('ul');
        ul.className = 't-read-notes';
        const grid = document.querySelector('.t-read-grid');
        grid?.parentNode.insertBefore(ul, grid);
        return ul;
      })();
      notes.innerHTML = (res.errors || ['Could not add that position.']).map((n) => '<li>' + esc(n) + '</li>').join('');
      return;
    }
    closeRead();
  }

})();
