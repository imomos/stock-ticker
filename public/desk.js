/* Your Positions + Price Alerts. Stored only in this browser's localStorage.
   Not synced to any brokerage. Alerts fire only while this tab is open. */
(function () {
  const POS_KEY = 'ticker-positions-v1';
  const ALERT_KEY = 'ticker-alerts-v1';
  const posEl = document.getElementById('positions');
  const alertEl = document.getElementById('alerts');
  const bannerEl = document.getElementById('alert-banners');

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n, d = 2) => (n == null || !Number.isFinite(n) ? null : n);
  const usd = (n, d = 2) => {
    if (n == null || !Number.isFinite(Number(n))) return 'unavailable';
    const v = Number(n);
    const body = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
    return (v < 0 ? '-$' : '$') + body;
  };
  const pct = (n) => (n == null || !Number.isFinite(n) ? 'unavailable' : (n > 0 ? '+' : '') + n.toFixed(2) + '%');
  const fmtExp = (iso) => {
    if (!iso) return '—';
    const [y, m, d] = String(iso).split('-').map(Number);
    if (!y || !m || !d) return String(iso);
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
  };
  const contractLabel = (p) => `${p.symbol} ${fmtExp(p.exp)} $${Number(p.strike)} ${p.type === 'call' ? 'Call' : 'Put'}`;
  const posKey = (p) => [p.symbol, p.exp, p.type, Number(p.strike)].join('|');
  const uid = (p) => p + Math.random().toString(36).slice(2, 8) + Date.now().toString(36);

  function load(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : fallback;
      return Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }
  function save(key, val) {
    localStorage.setItem(key, JSON.stringify(val));
  }

  let positions = load(POS_KEY, []);
  let alerts = load(ALERT_KEY, []);
  let editingId = null;
  let posMsg = '';
  const marks = new Map(); // posKey -> { mid, bid, ask, last, at, error }
  let markTimer = 0;

  function midFromSide(s) {
    if (globalThis.positionMark?.midFromSide) return globalThis.positionMark.midFromSide(s);
    if (!s) return null;
    if (s.bid != null && s.ask != null && Number.isFinite(s.bid) && Number.isFinite(s.ask)) {
      return Math.round(((s.bid + s.ask) / 2) * 100) / 100;
    }
    if (s.last != null && Number.isFinite(s.last)) return s.last;
    if (s.bid != null && Number.isFinite(s.bid)) return s.bid;
    if (s.ask != null && Number.isFinite(s.ask)) return s.ask;
    return null;
  }

  async function fetchChain(symbol, exp) {
    const url = `/api/options/chain?symbol=${encodeURIComponent(symbol)}&exp=${encodeURIComponent(exp)}`;
    const r = await fetch(url);
    if (!r.ok) throw new Error('chain unavailable');
    return r.json();
  }

  async function refreshMarks() {
    const needed = [];
    for (const p of positions) needed.push({ symbol: p.symbol, exp: p.exp, type: p.type, strike: Number(p.strike) });
    for (const a of alerts) {
      if (a.kind === 'option') needed.push({ symbol: a.symbol, exp: a.exp, type: a.type, strike: Number(a.strike) });
    }
    const groups = new Map();
    for (const n of needed) {
      if (!n.symbol || !n.exp) continue;
      const g = n.symbol + '|' + n.exp;
      if (!groups.has(g)) groups.set(g, { symbol: n.symbol, exp: n.exp, items: [] });
      groups.get(g).items.push(n);
    }
    await Promise.all([...groups.values()].map(async (g) => {
      try {
        const data = await fetchChain(g.symbol, g.exp);
        for (const item of g.items) {
          const row = (data.strikes || []).find((s) => Number(s.strike) === Number(item.strike));
          const side = row ? row[item.type === 'call' ? 'call' : 'put'] : null;
          const mid = midFromSide(side);
          marks.set(posKey(item), {
            mid,
            bid: side?.bid ?? null,
            ask: side?.ask ?? null,
            last: side?.last ?? null,
            delayed: true,
            at: data.fetchedAt || new Date().toISOString(),
            error: mid == null ? 'unavailable' : null,
          });
        }
      } catch {
        for (const item of g.items) {
          const k = posKey(item);
          if (!marks.has(k)) marks.set(k, { mid: null, error: 'unavailable', delayed: true, at: new Date().toISOString() });
        }
      }
    }));
    if (!posEl.hidden) paintPositions();
    checkOptionAlerts();
  }

  function scheduleMarks() {
    clearTimeout(markTimer);
    const need = positions.length || alerts.some((a) => a.kind === 'option' && a.enabled !== false);
    if (!need) return;
    const delay = document.hidden ? 30_000 : 15_000;
    markTimer = setTimeout(async () => {
      await refreshMarks();
      scheduleMarks();
    }, delay);
  }

  function validatePosition(raw) {
    const symbol = String(raw.symbol || '').trim().toUpperCase();
    const exp = String(raw.exp || '').trim();
    const type = raw.type === 'call' || raw.type === 'put' ? raw.type : null;
    const strike = Number(raw.strike);
    const qty = Number(raw.qty);
    const avg = Number(raw.avg);
    const errors = [];
    if (!/^[A-Z][A-Z0-9.]{0,7}$/.test(symbol)) errors.push('Enter a symbol.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(exp)) errors.push('Enter expiration as YYYY-MM-DD.');
    if (!type) errors.push('Choose call or put.');
    if (!Number.isFinite(strike) || strike <= 0) errors.push('Enter a strike.');
    if (!Number.isFinite(qty) || !Number.isInteger(qty) || qty === 0) errors.push('Enter a whole number of contracts (not zero).');
    if (!Number.isFinite(avg) || avg < 0) errors.push('Enter average cost per contract.');
    if (errors.length) return { ok: false, errors };
    return { ok: true, value: { symbol, exp, type, strike, qty, avg, notes: String(raw.notes || '') } };
  }

  function upsertPosition(raw, opts = {}) {
    const v = validatePosition(raw);
    if (!v.ok) return v;
    const now = new Date().toISOString();
    if (opts.id) {
      const i = positions.findIndex((p) => p.id === opts.id);
      if (i >= 0) {
        positions[i] = { ...positions[i], ...v.value, id: opts.id };
        save(POS_KEY, positions);
        return { ok: true, position: positions[i], updated: true };
      }
    }
    const existing = positions.find((p) => posKey(p) === posKey(v.value));
    if (existing && opts.upsert !== false) {
      existing.qty = v.value.qty;
      existing.avg = v.value.avg;
      if (v.value.notes) existing.notes = v.value.notes;
      save(POS_KEY, positions);
      return { ok: true, position: existing, updated: true };
    }
    const position = { id: uid('p_'), ...v.value, addedAt: now };
    positions.push(position);
    save(POS_KEY, positions);
    return { ok: true, position, updated: false };
  }

  function removePosition(id) {
    positions = positions.filter((p) => p.id !== id);
    save(POS_KEY, positions);
  }

  function glClass(n) {
    if (n == null || !Number.isFinite(n) || n === 0) return 'flat';
    return n > 0 ? 'up' : 'down';
  }

  function posStats(p) {
    const m = marks.get(posKey(p));
    const side = m ? { bid: m.bid, ask: m.ask, last: m.last } : null;
    const computed = globalThis.positionMark?.positionValue
      ? globalThis.positionMark.positionValue(p, side)
      : null;
    if (computed) return { ...computed, delayed: true, error: computed.mark == null ? (m?.error || 'unavailable') : null };
    const mid = m && m.mid != null ? m.mid : null;
    const value = mid != null ? p.qty * mid * 100 : null;
    const cost = p.qty * p.avg * 100;
    const gl = value != null ? value - cost : null;
    const glPct = mid != null && p.avg ? ((mid - p.avg) / p.avg) * 100 : null;
    return { mark: mid, mid, value, cost, gl, glPct, delayed: true, error: m?.error };
  }

  function bidAskLine(s) {
    const bid = s.bid != null ? usd(s.bid) : 'unavailable';
    const ask = s.ask != null ? usd(s.ask) : 'unavailable';
    return 'Bid ' + bid + ' · Ask ' + ask;
  }

  function markBlock(s) {
    if (s.mark == null) {
      const mid = s.mid != null ? 'Mid ' + usd(s.mid) : 'Mid unavailable';
      return '<b class="sm"><span class="flat">unavailable</span> <span class="mark-note">delayed</span></b>'
        + (s.basisLabel ? '<span class="mark-basis">' + esc(s.basisLabel) + '</span>' : '');
    }
    return '<b class="sm">' + usd(s.mark) + ' <span class="mark-note">delayed</span></b>'
      + '<span class="mark-basis">' + esc(s.basisLabel || (s.basis === 'bid' ? 'Marked at bid' : s.basis === 'ask' ? 'Marked at ask' : 'Marked at last')) + '</span>';
  }

  function formValues() {
    const edit = editingId ? positions.find((p) => p.id === editingId) : null;
    return edit || { symbol: '', exp: '', strike: '', type: 'put', qty: '', avg: '', notes: '' };
  }

  function paintPositions() {
    if (!posEl) return;
    const f = formValues();
    const cards = positions.map((p) => {
      const s = posStats(p);
      return `<article class="pos-card" data-id="${esc(p.id)}">
        <div class="pos-head">
          <div>
            <div class="pos-contract">${esc(contractLabel(p))}</div>
            <div class="pos-qty">${p.qty > 0 ? 'Long' : 'Short'} ${esc(Math.abs(p.qty))} contract${Math.abs(p.qty) === 1 ? '' : 's'}</div>
          </div>
        </div>
        <div class="pos-grid">
          <div><span>AVG COST</span><b class="sm">${usd(p.avg)}</b></div>
          <div class="pos-mark"><span>MARK</span>${markBlock(s)}</div>
          <div><span>TOTAL VALUE</span><b>${s.value != null ? usd(s.value, 2) : 'unavailable'}</b></div>
          <div><span>GAIN / LOSS</span><b class="${glClass(s.gl)}">${s.gl != null ? usd(s.gl, 2) + '  ' + pct(s.glPct) : 'unavailable'}</b></div>
          <div class="pos-quotes"><span class="mark-note">Mid ${s.mid != null ? usd(s.mid) : 'unavailable'} · ${esc(bidAskLine(s))}</span></div>
        </div>
        <div class="pos-actions">
          <button type="button" data-posedit="${esc(p.id)}">Edit</button>
          <button type="button" data-posremove="${esc(p.id)}">Remove</button>
        </div>
      </article>`;
    }).join('');

    let totalVal = 0;
    let totalCost = 0;
    let totalGl = 0;
    let missing = 0;
    for (const p of positions) {
      const s = posStats(p);
      totalCost += s.cost;
      if (s.value == null) missing += 1;
      else {
        totalVal += s.value;
        totalGl += s.gl;
      }
    }
    const allStats = positions.map(posStats);
    const basisLabel = globalThis.positionMark?.portfolioBasisLabel
      ? globalThis.positionMark.portfolioBasisLabel(allStats)
      : 'Marked at bid';
    const totals = positions.length ? `<div class="pos-totals">
      <div class="row"><span>Portfolio cost</span><b class="sm">${usd(totalCost)}</b></div>
      <div class="row"><span>Portfolio value ${missing ? '(marks missing for ' + missing + ')' : ''}</span><b>${missing === positions.length ? 'unavailable' : usd(totalVal)}</b></div>
      ${basisLabel && missing !== positions.length ? `<div class="row totals-basis"><span class="mark-basis">${esc(basisLabel)}</span></div>` : ''}
      <div class="row"><span>Total gain / loss</span><b class="${glClass(missing === positions.length ? null : totalGl)}">${missing === positions.length ? 'unavailable' : usd(totalGl) + '  ' + pct(totalCost ? (totalGl / Math.abs(totalCost)) * 100 : null)}</b></div>
    </div>` : '';

    posEl.innerHTML = `<div class="desk-panel" role="dialog" aria-modal="true" aria-labelledby="pos-title">
      <div class="desk-top">
        <button type="button" class="icon-btn" data-posclose aria-label="Close">✕</button>
        <div class="desk-title" id="pos-title">YOUR POSITIONS</div>
        <span></span>
      </div>
      <div class="desk-scroll">
        <p class="desk-banner">These are tracked by hand on this device. They are not synced to a brokerage. Long positions are marked at the bid and short positions at the ask (conservative). The app's quotes are delayed about 15 minutes and can differ from your broker's live mark, which may be lower than the bid.</p>
        ${posMsg ? `<p class="t-msg" id="pos-msg">${esc(posMsg)}</p>` : ''}
        ${positions.length ? cards : '<p class="desk-empty">No positions yet. Add one below, or upload a Positions screenshot — nothing is prefilled.</p>'}
        ${totals}
        <h3 class="desk-title" style="text-align:left;margin:18px 0 8px;letter-spacing:.08em">${editingId ? 'EDIT POSITION' : 'ADD A POSITION'}</h3>
        <form id="pos-form" class="desk-form" autocomplete="off">
          <div><label for="pos-symbol">Symbol</label><input id="pos-symbol" name="symbol" value="${esc(f.symbol)}" autocapitalize="characters" required></div>
          <div><label for="pos-exp">Expiration</label><input id="pos-exp" name="exp" placeholder="YYYY-MM-DD" value="${esc(f.exp)}" required></div>
          <div><label for="pos-strike">Strike</label><input id="pos-strike" name="strike" inputmode="decimal" value="${esc(f.strike)}" required></div>
          <div><label for="pos-type">Call / Put</label>
            <select id="pos-type" name="type">
              <option value="put" ${f.type === 'put' ? 'selected' : ''}>Put</option>
              <option value="call" ${f.type === 'call' ? 'selected' : ''}>Call</option>
            </select>
          </div>
          <div><label for="pos-qty">Contracts</label><input id="pos-qty" name="qty" inputmode="numeric" value="${esc(f.qty)}" required></div>
          <div><label for="pos-avg">Average cost</label><input id="pos-avg" name="avg" inputmode="decimal" value="${esc(f.avg)}" required></div>
          <div class="full pos-actions" style="margin:0">
            <button type="submit" class="primary">${editingId ? 'Save changes' : 'Add position'}</button>
            ${editingId ? '<button type="button" data-poseditcancel>Cancel edit</button>' : ''}
            <button type="button" id="pos-upload">Upload screenshot</button>
            <input id="pos-file" type="file" accept="image/*" hidden>
          </div>
        </form>
        <p class="desk-empty">The screenshot is read in this browser and is not uploaded to a server. Average cost comes from “Average cost,” not the last mark.</p>
      </div>
    </div>`;
  }

  function openPositions() {
    posEl.hidden = false;
    paintPositions();
    refreshMarks().then(scheduleMarks);
  }
  function closePositions() {
    posEl.hidden = true;
    editingId = null;
    posMsg = '';
    posEl.innerHTML = '';
  }

  function readForm(form) {
    const fd = new FormData(form);
    return {
      symbol: fd.get('symbol'),
      exp: fd.get('exp'),
      strike: fd.get('strike'),
      type: fd.get('type'),
      qty: fd.get('qty'),
      avg: fd.get('avg'),
    };
  }

  function addFromDraft(draft, source) {
    const res = upsertPosition({
      symbol: draft.symbol,
      exp: draft.exp,
      strike: draft.strike,
      type: draft.type,
      qty: draft.qty,
      avg: draft.avg,
    }, { upsert: true });
    if (!res.ok) return res;
    posMsg = (res.updated ? 'Updated ' : 'Added ') + contractLabel(res.position)
      + (source ? ' from the screenshot.' : '.')
      + ' Tracked by hand on this device — not synced to a brokerage.';
    editingId = null;
    paintPositions();
    refreshMarks().then(scheduleMarks);
    return res;
  }

  async function handlePosScreenshot(file) {
    posMsg = 'Reading screenshot in this browser. Nothing is uploaded.';
    paintPositions();
    try {
      if (typeof readTicketImage !== 'function') throw new Error('The on-device reader is not available.');
      const { text } = await readTicketImage(file, (msg) => { posMsg = msg; const el = document.getElementById('pos-msg'); if (el) el.textContent = msg; });
      if (typeof parseTicketText !== 'function') throw new Error('The screenshot parser is not available.');
      const parsed = parseTicketText(text);
      const avg = parsed.extras?.averageCost;
      const draft = {
        symbol: parsed.symbol || '',
        exp: parsed.exp || '',
        strike: parsed.strike ?? '',
        type: parsed.type || 'put',
        qty: parsed.qty ?? '',
        avg: avg != null ? avg : '',
      };
      const form = document.getElementById('pos-form');
      if (form) {
        form.symbol.value = draft.symbol;
        form.exp.value = draft.exp;
        form.strike.value = draft.strike;
        form.type.value = draft.type;
        form.qty.value = draft.qty;
        form.avg.value = draft.avg;
      }
      const ready = validatePosition(draft);
      if (ready.ok) {
        const label = `${Math.abs(ready.value.qty)} × ${contractLabel(ready.value)} @ ${usd(ready.value.avg)}`;
        posMsg = `Read ${label}. Average cost is ${usd(ready.value.avg)}`
          + (parsed.extras?.last != null ? ` (last mark ${usd(parsed.extras.last)} was not used as average cost).` : '.')
          + ' Tap “Add position” to save it on this device.';
        // One-tap: already filled; also offer an explicit confirm button message.
      } else {
        posMsg = 'I could not fill every field from the screenshot: ' + ready.errors.join(' ') + ' Check the form and add it by hand if needed.';
      }
      paintPositions();
      // restore form values after paint
      const form2 = document.getElementById('pos-form');
      if (form2) {
        form2.symbol.value = draft.symbol;
        form2.exp.value = draft.exp;
        form2.strike.value = draft.strike;
        form2.type.value = draft.type || 'put';
        form2.qty.value = draft.qty;
        form2.avg.value = draft.avg;
      }
    } catch (err) {
      posMsg = (err && err.message) || 'Could not read that screenshot.';
      paintPositions();
    }
  }

  posEl?.addEventListener('click', (e) => {
    if (e.target.closest('[data-posclose]')) { closePositions(); return; }
    const edit = e.target.closest('[data-posedit]');
    if (edit) { editingId = edit.getAttribute('data-posedit'); posMsg = ''; paintPositions(); return; }
    if (e.target.closest('[data-poseditcancel]')) { editingId = null; paintPositions(); return; }
    const rm = e.target.closest('[data-posremove]');
    if (rm) {
      const id = rm.getAttribute('data-posremove');
      const p = positions.find((x) => x.id === id);
      if (p && confirm('Remove ' + contractLabel(p) + ' from Your Positions? This does not contact a brokerage.')) {
        removePosition(id);
        if (editingId === id) editingId = null;
        posMsg = 'Removed ' + contractLabel(p) + '.';
        paintPositions();
      }
      return;
    }
    if (e.target.id === 'pos-upload') {
      document.getElementById('pos-file')?.click();
    }
  });
  posEl?.addEventListener('change', (e) => {
    if (e.target.id === 'pos-file' && e.target.files?.[0]) handlePosScreenshot(e.target.files[0]);
  });
  posEl?.addEventListener('submit', (e) => {
    if (e.target.id !== 'pos-form') return;
    e.preventDefault();
    const draft = readForm(e.target);
    const res = upsertPosition(draft, { id: editingId, upsert: true });
    if (!res.ok) { posMsg = res.errors.join(' '); paintPositions(); return; }
    posMsg = (editingId ? 'Saved ' : 'Added ') + contractLabel(res.position) + '. Tracked by hand on this device — not synced to a brokerage.';
    editingId = null;
    paintPositions();
    refreshMarks().then(scheduleMarks);
  });

  // ---------- Alerts ----------
  let alertMsg = '';
  const liveBanners = [];

  function conditionLabel(a) {
    if (a.condition === 'above') return 'above ' + usd(a.price);
    if (a.condition === 'below') return 'below ' + usd(a.price);
    if (a.condition === 'pct_up') return 'up ' + a.pct + '% from ' + usd(a.ref);
    if (a.condition === 'pct_down') return 'down ' + a.pct + '% from ' + usd(a.ref);
    return a.condition;
  }
  function subjectLabel(a) {
    if (a.kind === 'option') return contractLabel(a);
    return a.symbol;
  }

  function validateAlert(raw) {
    const kind = raw.kind === 'option' ? 'option' : 'stock';
    const symbol = String(raw.symbol || '').trim().toUpperCase();
    const condition = ['above', 'below', 'pct_up', 'pct_down'].includes(raw.condition) ? raw.condition : null;
    const errors = [];
    if (!symbol || !/^[A-Z][A-Z0-9._^=-]{0,14}$/.test(symbol)) errors.push('Enter a symbol.');
    if (!condition) errors.push('Choose a condition.');
    const out = { kind, symbol, condition, enabled: raw.enabled !== false };
    if (kind === 'option') {
      out.exp = String(raw.exp || '').trim();
      out.strike = Number(raw.strike);
      out.type = raw.type === 'call' || raw.type === 'put' ? raw.type : null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(out.exp)) errors.push('Enter the option expiration as YYYY-MM-DD.');
      if (!out.type) errors.push('Choose call or put.');
      if (!Number.isFinite(out.strike) || out.strike <= 0) errors.push('Enter a strike.');
    }
    if (condition === 'above' || condition === 'below') {
      out.price = Number(raw.price);
      if (!Number.isFinite(out.price) || out.price < 0) errors.push('Enter a trigger price.');
    } else {
      out.pct = Number(raw.pct);
      out.ref = Number(raw.ref);
      if (!Number.isFinite(out.pct) || out.pct <= 0) errors.push('Enter a percent move.');
      if (!Number.isFinite(out.ref) || out.ref <= 0) errors.push('Enter the reference price the percent is measured from (usually the price when you set the alert).');
    }
    if (errors.length) return { ok: false, errors };
    return { ok: true, value: out };
  }

  function addAlert(raw) {
    const v = validateAlert(raw);
    if (!v.ok) return v;
    const a = { id: uid('a_'), ...v.value, latched: false, lastFiredAt: null, createdAt: new Date().toISOString() };
    alerts.push(a);
    save(ALERT_KEY, alerts);
    return { ok: true, alert: a };
  }

  function currentStockPrice(symbol) {
    const q = window.__quotes?.get?.(symbol) || null;
    if (q && q.price != null && Number.isFinite(q.price)) return q.price;
    // fallback: lastQuotes is not exported; event fills a cache
    const c = stockCache.get(symbol);
    return c != null ? c : null;
  }

  const stockCache = new Map();

  function isHit(a, price) {
    if (price == null || !Number.isFinite(price)) return false;
    if (a.condition === 'above') return price >= a.price;
    if (a.condition === 'below') return price <= a.price;
    if (a.condition === 'pct_up') return a.ref > 0 && ((price - a.ref) / a.ref) * 100 >= a.pct;
    if (a.condition === 'pct_down') return a.ref > 0 && ((a.ref - price) / a.ref) * 100 >= a.pct;
    return false;
  }

  function beep() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = beep._ctx || (beep._ctx = new Ctx());
      if (ctx.state === 'suspended') ctx.resume();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.12, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
      o.connect(g);
      g.connect(ctx.destination);
      o.start();
      o.stop(ctx.currentTime + 0.4);
    } catch { /* ignore */ }
  }

  function announce(a, price) {
    const dir = (a.condition === 'below' || a.condition === 'pct_down') ? 'down' : 'up';
    const text = `${subjectLabel(a)} is ${usd(price)} — alert: ${conditionLabel(a)}`;
    liveBanners.unshift({ id: uid('b_'), text, dir, at: Date.now() });
    if (liveBanners.length > 6) liveBanners.length = 6;
    paintBanners();
    try { if (navigator.vibrate) navigator.vibrate([80, 40, 80]); } catch { /* ignore */ }
    beep();
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try { new Notification('Ticker alert', { body: text, tag: a.id }); } catch { /* ignore */ }
    }
  }

  function paintBanners() {
    if (!bannerEl) return;
    bannerEl.innerHTML = liveBanners.map((b) =>
      `<div class="alert-banner ${esc(b.dir)}" role="status"><span>${esc(b.text)}</span><button type="button" data-bannerx="${esc(b.id)}" aria-label="Dismiss">✕</button></div>`
    ).join('');
  }

  function checkAlert(a, price) {
    if (a.enabled === false) return;
    const hit = isHit(a, price);
    if (hit && !a.latched) {
      a.latched = true;
      a.lastFiredAt = new Date().toISOString();
      a.lastPrice = price;
      save(ALERT_KEY, alerts);
      announce(a, price);
      if (!alertEl.hidden) paintAlerts();
    } else if (!hit && a.latched) {
      a.latched = false;
      save(ALERT_KEY, alerts);
    }
  }

  function checkStockAlerts() {
    for (const a of alerts) {
      if (a.kind !== 'stock') continue;
      checkAlert(a, currentStockPrice(a.symbol) ?? stockCache.get(a.symbol));
    }
  }
  function checkOptionAlerts() {
    for (const a of alerts) {
      if (a.kind !== 'option') continue;
      const m = marks.get(posKey(a));
      checkAlert(a, m?.mid ?? null);
    }
  }

  function defaultRef(kind, symbol, rest) {
    if (kind === 'stock') return currentStockPrice(symbol) ?? stockCache.get(symbol) ?? null;
    const m = marks.get(posKey({ symbol, exp: rest.exp, type: rest.type, strike: rest.strike }));
    return m?.mid ?? null;
  }

  function paintAlerts() {
    if (!alertEl) return;
    const perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
    const cards = alerts.map((a) => `<article class="al-card" data-id="${esc(a.id)}">
      <div class="al-head">
        <div>
          <div class="pos-contract">${esc(subjectLabel(a))}</div>
          <div class="pos-qty">${esc(conditionLabel(a))}${a.latched ? ' · currently triggered' : ''}${a.enabled === false ? ' · paused' : ''}</div>
        </div>
      </div>
      <div class="al-actions">
        <button type="button" data-alenable="${esc(a.id)}">${a.enabled === false ? 'Resume' : 'Pause'}</button>
        <button type="button" data-alremove="${esc(a.id)}">Remove</button>
      </div>
    </article>`).join('');
    const watch = (window.__symbols ? window.__symbols() : []).map((s) => `<option value="${esc(s)}">`).join('');
    alertEl.innerHTML = `<div class="desk-panel" role="dialog" aria-modal="true" aria-labelledby="al-title">
      <div class="desk-top">
        <button type="button" class="icon-btn" data-alclose aria-label="Close">✕</button>
        <div class="desk-title" id="al-title">PRICE ALERTS</div>
        <span></span>
      </div>
      <div class="desk-scroll">
        <p class="desk-banner">Alerts only work while the app is open. There is no push server, so they are checked when quotes refresh in this tab. You will get an in-page banner, and a vibration or sound if the browser allows it. Browser notifications only appear if you grant permission — they still require this tab to be open.</p>
        ${alertMsg ? `<p class="t-msg">${esc(alertMsg)}</p>` : ''}
        ${alerts.length ? cards : '<p class="desk-empty">No alerts yet.</p>'}
        <h3 class="desk-title" style="text-align:left;margin:18px 0 8px;letter-spacing:.08em">ADD AN ALERT</h3>
        <form id="al-form" class="desk-form" autocomplete="off">
          <div><label for="al-kind">On</label>
            <select id="al-kind" name="kind">
              <option value="stock">A stock / ticker</option>
              <option value="option">An option contract</option>
            </select>
          </div>
          <div><label for="al-symbol">Symbol</label><input id="al-symbol" name="symbol" list="al-syms" autocapitalize="characters" required><datalist id="al-syms">${watch}</datalist></div>
          <div class="al-opt" hidden><label for="al-exp">Expiration</label><input id="al-exp" name="exp" placeholder="YYYY-MM-DD"></div>
          <div class="al-opt" hidden><label for="al-strike">Strike</label><input id="al-strike" name="strike" inputmode="decimal"></div>
          <div class="al-opt" hidden><label for="al-type">Call / Put</label>
            <select id="al-type" name="type"><option value="put">Put</option><option value="call">Call</option></select>
          </div>
          <div><label for="al-cond">Condition</label>
            <select id="al-cond" name="condition">
              <option value="above">Price goes above</option>
              <option value="below">Price goes below</option>
              <option value="pct_up">Percent up from a reference</option>
              <option value="pct_down">Percent down from a reference</option>
            </select>
          </div>
          <div data-alprice><label for="al-price">Trigger price</label><input id="al-price" name="price" inputmode="decimal"></div>
          <div data-alpct hidden><label for="al-pct">Percent</label><input id="al-pct" name="pct" inputmode="decimal" placeholder="5"></div>
          <div data-alpct hidden><label for="al-ref">Reference price</label><input id="al-ref" name="ref" inputmode="decimal" placeholder="current, if known"></div>
          <div class="full pos-actions" style="margin:0">
            <button type="submit">Add alert</button>
            ${perm === 'default' ? '<button type="button" id="al-notify">Allow browser notifications</button>' : ''}
            ${perm === 'granted' ? '<span class="desk-empty">Browser notifications are allowed (still only while this tab is open).</span>' : ''}
            ${perm === 'denied' ? '<span class="desk-empty">Browser notifications are blocked. In-page banners will still appear while the tab is open.</span>' : ''}
          </div>
        </form>
      </div>
    </div>`;
    wireAlertFormToggles();
  }

  function wireAlertFormToggles() {
    const kind = document.getElementById('al-kind');
    const cond = document.getElementById('al-cond');
    const sync = () => {
      const opt = kind?.value === 'option';
      document.querySelectorAll('.al-opt').forEach((el) => { el.hidden = !opt; });
      const pct = cond?.value === 'pct_up' || cond?.value === 'pct_down';
      document.querySelectorAll('[data-alpct]').forEach((el) => { el.hidden = !pct; });
      const pr = document.querySelector('[data-alprice]');
      if (pr) pr.hidden = pct;
    };
    kind?.addEventListener('change', sync);
    cond?.addEventListener('change', sync);
    document.getElementById('al-symbol')?.addEventListener('change', fillRef);
    document.getElementById('al-exp')?.addEventListener('change', fillRef);
    document.getElementById('al-strike')?.addEventListener('change', fillRef);
    document.getElementById('al-type')?.addEventListener('change', fillRef);
    function fillRef() {
      const ref = document.getElementById('al-ref');
      const price = document.getElementById('al-price');
      const sym = document.getElementById('al-symbol')?.value?.toUpperCase();
      const k = document.getElementById('al-kind')?.value;
      const cur = defaultRef(k, sym, {
        exp: document.getElementById('al-exp')?.value,
        type: document.getElementById('al-type')?.value,
        strike: document.getElementById('al-strike')?.value,
      });
      if (cur != null) {
        if (ref && !ref.value) ref.placeholder = String(cur);
        if (price && !price.value) price.placeholder = String(cur);
      }
    }
    sync();
    fillRef();
  }

  function openAlerts() {
    alertEl.hidden = false;
    paintAlerts();
    if (alerts.some((a) => a.kind === 'option')) refreshMarks().then(scheduleMarks);
  }
  function closeAlerts() {
    alertEl.hidden = true;
    alertEl.innerHTML = '';
  }

  alertEl?.addEventListener('click', (e) => {
    if (e.target.closest('[data-alclose]')) { closeAlerts(); return; }
    const rm = e.target.closest('[data-alremove]');
    if (rm) {
      const id = rm.getAttribute('data-alremove');
      alerts = alerts.filter((a) => a.id !== id);
      save(ALERT_KEY, alerts);
      alertMsg = 'Alert removed.';
      paintAlerts();
      return;
    }
    const en = e.target.closest('[data-alenable]');
    if (en) {
      const id = en.getAttribute('data-alenable');
      const a = alerts.find((x) => x.id === id);
      if (a) { a.enabled = a.enabled === false; a.latched = false; save(ALERT_KEY, alerts); paintAlerts(); }
      return;
    }
    if (e.target.id === 'al-notify' && typeof Notification !== 'undefined') {
      Notification.requestPermission().then(() => paintAlerts());
    }
  });
  alertEl?.addEventListener('submit', (e) => {
    if (e.target.id !== 'al-form') return;
    e.preventDefault();
    const fd = new FormData(e.target);
    const raw = {
      kind: fd.get('kind'),
      symbol: fd.get('symbol'),
      exp: fd.get('exp'),
      strike: fd.get('strike'),
      type: fd.get('type'),
      condition: fd.get('condition'),
      price: fd.get('price'),
      pct: fd.get('pct'),
      ref: fd.get('ref'),
    };
    if ((raw.condition === 'pct_up' || raw.condition === 'pct_down') && !raw.ref) {
      const cur = defaultRef(raw.kind, String(raw.symbol || '').toUpperCase(), raw);
      if (cur != null) raw.ref = cur;
    }
    const res = addAlert(raw);
    if (!res.ok) { alertMsg = res.errors.join(' '); paintAlerts(); return; }
    alertMsg = 'Alert saved on this device. It will only fire while this tab is open.';
    paintAlerts();
    if (res.alert.kind === 'option') refreshMarks().then(scheduleMarks);
    checkStockAlerts();
    checkOptionAlerts();
  });

  bannerEl?.addEventListener('click', (e) => {
    const x = e.target.closest('[data-bannerx]');
    if (!x) return;
    const id = x.getAttribute('data-bannerx');
    const i = liveBanners.findIndex((b) => b.id === id);
    if (i >= 0) liveBanners.splice(i, 1);
    paintBanners();
  });

  document.getElementById('positions-btn')?.addEventListener('click', () => {
    closeAlerts();
    openPositions();
  });
  document.getElementById('alerts-btn')?.addEventListener('click', () => {
    closePositions();
    openAlerts();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!posEl.hidden) closePositions();
    if (!alertEl.hidden) closeAlerts();
  });
  document.addEventListener('ticker-quotes', (e) => {
    const quotes = e.detail?.quotes;
    if (quotes && typeof quotes.forEach === 'function') {
      quotes.forEach((q, sym) => {
        if (q && q.price != null) stockCache.set(sym || q.symbol, q.price);
      });
    }
    checkStockAlerts();
  });
  document.addEventListener('visibilitychange', () => scheduleMarks());

  window.addTrackedPosition = function addTrackedPosition(draft) {
    const res = addFromDraft(draft, 'screenshot');
    if (res.ok) openPositions();
    return res;
  };
  window.openPositions = openPositions;
  window.openAlerts = openAlerts;
  window.__positions = () => positions.slice();
  window.__alerts = () => alerts.slice();
  window.__alertBanners = () => liveBanners.slice();
  window.__checkAlertsNow = () => { checkStockAlerts(); checkOptionAlerts(); };

  if (positions.length || alerts.some((a) => a.kind === 'option')) {
    refreshMarks().then(scheduleMarks);
  }
})();
