const DEFAULTS = [
  'SPY', 'QQQ', 'DIA', 'TSLA', 'NVDA', 'AAPL', 'MSFT',
  'AMZN', 'META', 'GOOGL', 'ASTS', 'BTC-USD', 'CL=F', '^TNX',
];
const STORAGE_KEY = 'stock-ticker-watchlist';
const POLL_MS = 5000;
const POLL_HIDDEN_MS = 30000;

const rowsEl = document.getElementById('rows');
const tapeEl = document.getElementById('tape');
const statusEl = document.getElementById('market-status');
const clockEl = document.getElementById('clock');
const sourceNoteEl = document.getElementById('source-note');
const addForm = document.getElementById('add-form');
const addInput = document.getElementById('add-symbol');
const addError = document.getElementById('add-error');
const resetBtn = document.getElementById('reset-btn');
const overlay = document.getElementById('overlay');
const sheetTitle = document.getElementById('sheet-title');
const sheetSub = document.getElementById('sheet-sub');
const sheetPrice = document.getElementById('sheet-price');
const sheetClose = document.getElementById('sheet-close');
const statsEl = document.getElementById('stats');
const canvas = document.getElementById('chart');
const chartEmpty = document.getElementById('chart-empty');
const crosshair = document.getElementById('crosshair');

let symbols = loadWatchlist();
let lastQuotes = new Map();
let pollTimer = null;
let openSymbol = null;
let chartPoints = [];
let chartMeta = null;

function loadWatchlist() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [...DEFAULTS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.length) return [...DEFAULTS];
    const out = [];
    const seen = new Set();
    for (const item of parsed) {
      const s = String(item || '').trim().toUpperCase();
      if (!/^[A-Z0-9.^*=@-]{1,15}$/.test(s) || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out.length ? out : [...DEFAULTS];
  } catch {
    return [...DEFAULTS];
  }
}

function saveWatchlist() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(symbols));
}

function clockNow() {
  const now = new Date();
  clockEl.textContent = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(now) + ' PT';
}

function direction(change) {
  if (change == null || change === 0) return 'flat';
  return change > 0 ? 'up' : 'down';
}

function usdDigits(value) {
  return Math.abs(value) >= 0.1 ? 2 : 4;
}

function formatPrice(q, value = q?.price) {
  if (value == null || !q) return '—';
  if (q.unit === 'percent') {
    return value.toFixed(Math.abs(value) >= 10 ? 2 : 3) + '%';
  }
  const digits = usdDigits(value);
  return value.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function formatChange(q, value = q?.change) {
  if (value == null || !q) return '—';
  const sign = value > 0 ? '+' : '';
  if (q.unit === 'percent') return sign + value.toFixed(3);
  const digits = usdDigits(value);
  return sign + value.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function formatPct(value) {
  if (value == null) return '—';
  const sign = value > 0 ? '+' : '';
  return sign + value.toFixed(2) + '%';
}

function formatVolume(v) {
  if (v == null) return '—';
  const abs = Math.abs(v);
  if (abs >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (abs >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (abs >= 1e3) return (v / 1e3).toFixed(1) + 'K';
  return String(Math.round(v));
}

function extText(q) {
  if (!q?.ext || q.ext.price == null) return '';
  const e = q.ext;
  const chg = e.change != null ? ` ${formatChange(q, e.change)} ${formatPct(e.changePct)}` : '';
  return `${e.kind} ${formatPrice(q, e.price)}${chg}`;
}

function extFresh(q) {
  const e = q?.ext;
  if (!e) return '';
  return `${e.freshness === 'live' ? 'LIVE' : 'LAST PRINT'}${e.asOfLabel ? ' · ' + e.asOfLabel : ''}`;
}

function freshnessLabel(q) {
  if (!q || !q.ok) return '';
  if (q.session === 'regular-close' && q.closeLabel) return q.closeLabel;
  const kind = q.freshness === 'live' && !q.delayed ? 'LIVE' : 'DELAYED';
  const when = q.asOfLabel || '';
  return when ? `${kind} · ${when}` : kind;
}

function showAddError(msg) {
  if (!msg) {
    addError.hidden = true;
    addError.textContent = '';
    return;
  }
  addError.hidden = false;
  addError.textContent = msg;
}

function setMarket(market) {
  if (!market) return;
  const status = market.status || 'unknown';
  statusEl.textContent = market.label || status.toUpperCase();
  statusEl.className = 'status status-' + status;
}

function rowHtml(q) {
  const dir = q.ok ? direction(q.change) : 'na';
  const un = !q.ok;
  const price = un ? 'unavailable' : formatPrice(q);
  const chg = un ? '—' : formatChange(q);
  const pct = un ? '—' : formatPct(q.changePct);
  const fresh = un ? '' : freshnessLabel(q);
  const freshClass = q.freshness === 'live' && !q.delayed ? 'live' : 'delayed';
  return `
    <td class="col-sym">
      <button type="button" class="sym-btn" data-open="${escapeAttr(q.symbol)}">
        ${escapeHtml(q.symbol)}
        <span class="name">${escapeHtml(q.name || '')}</span>
      </button>
    </td>
    <td class="num col-price">
      <span class="price">${price}</span>
      ${fresh ? `<span class="fresh ${freshClass}">${escapeHtml(fresh)}</span>` : ''}
      ${q.ext && q.ext.price != null ? `<span class="ext ${direction(q.ext.change)}"><b>${q.ext.kind}</b> ${formatPrice(q, q.ext.price)}${q.ext.change != null ? ' ' + formatChange(q, q.ext.change) + ' ' + formatPct(q.ext.changePct) : ''}<i>${escapeHtml(extFresh(q))}</i></span>` : ''}
    </td>
    <td class="num col-chg chg">${chg}</td>
    <td class="num col-pct pct">${pct}</td>
    <td class="num col-high">${un ? '—' : formatPrice(q, q.high)}</td>
    <td class="num col-low">${un ? '—' : formatPrice(q, q.low)}</td>
    <td class="num col-vol">${un ? '—' : formatVolume(q.volume)}</td>
    <td class="col-x"><button type="button" class="remove" data-remove="${escapeAttr(q.symbol)}" aria-label="Remove ${escapeAttr(q.symbol)}">×</button></td>
  `;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(s) {
  return escapeHtml(s);
}

function ensureRows(list) {
  const existing = new Map([...rowsEl.querySelectorAll('tr')].map((tr) => [tr.dataset.symbol, tr]));
  const order = [];
  for (const q of list) {
    let tr = existing.get(q.symbol);
    if (!tr) {
      tr = document.createElement('tr');
      tr.dataset.symbol = q.symbol;
    }
    const prev = lastQuotes.get(q.symbol);
    const dir = q.ok ? direction(q.change) : 'na';
    tr.className = dir + (q.ok ? '' : ' na');
    tr.innerHTML = rowHtml(q);
    if (prev && q.ok && prev.ok && prev.price != null && q.price != null && prev.price !== q.price) {
      tr.classList.add(q.price > prev.price ? 'flash-up' : 'flash-down');
    }
    order.push(tr);
  }
  rowsEl.replaceChildren(...order);
}

function tapeItem(q) {
  if (!q.ok) {
    return `<span class="tape-item na"><span class="sym">${escapeHtml(q.symbol)}</span> unavailable</span>`;
  }
  const dir = direction(q.change);
  return `<span class="tape-item ${dir}" data-sym="${escapeAttr(q.symbol)}"><span class="sym">${escapeHtml(q.symbol)}</span><span class="px">${formatPrice(q)}</span><span class="chg">${formatChange(q)} ${formatPct(q.changePct)}</span>${q.ext && q.ext.price != null ? `<span class="tape-ext ${direction(q.ext.change)}"><b>${q.ext.kind}</b> ${formatPrice(q, q.ext.price)}${q.ext.change != null ? ' ' + formatChange(q, q.ext.change) : ''}</span>` : ''}</span>`;
}

function renderTape(list) {
  const html = list.map(tapeItem).join('');
  // Duplicate for a seamless loop. If reduced motion, one copy is enough (CSS wraps).
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  tapeEl.innerHTML = reduced ? html : html + html;
}

function updateSourceNote(list) {
  const ok = list.filter((q) => q.ok);
  if (!ok.length) {
    sourceNoteEl.textContent = 'No quotes available right now.';
    return;
  }
  const sources = [...new Set(ok.map((q) => q.source).filter(Boolean))];
  const live = ok.filter((q) => q.freshness === 'live' && !q.delayed).length;
  const closed = ok.filter((q) => q.freshness === 'close').length;
  const delayed = ok.length - live - closed;
  const bits = [];
  if (sources.length) bits.push('Source: ' + sources.join(', '));
  if (live) bits.push(live + ' live');
  if (closed) bits.push(closed + ' at regular close');
  if (delayed) bits.push(delayed + ' delayed');
  const withExt = ok.filter((q) => q.ext && q.ext.price != null);
  if (withExt.length) bits.push(`${withExt[0].ext.kind} prices on ${withExt.length} (regular close shown first)`);
  bits.push('timestamps in PT');
  sourceNoteEl.textContent = bits.join(' · ');
}

async function refresh() {
  if (!symbols.length) {
    rowsEl.replaceChildren();
    tapeEl.replaceChildren();
    return;
  }
  const url = '/api/quotes?symbols=' + encodeURIComponent(symbols.join(','));
  const res = await fetch(url, { cache: 'no-store' });
  const data = await res.json();
  if (data.market) setMarket(data.market);
  const bySym = new Map((data.quotes || []).map((q) => [q.symbol, q]));
  const list = symbols.map((s) => bySym.get(s) || { ok: false, unavailable: true, symbol: s, error: 'unavailable' });
  ensureRows(list);
  renderTape(list);
  updateSourceNote(list);
  lastQuotes = new Map(list.map((q) => [q.symbol, q]));
  document.dispatchEvent(new CustomEvent('ticker-quotes', { detail: { quotes: lastQuotes, market: data.market || null } }));
  if (openSymbol) {
    const q = lastQuotes.get(openSymbol);
    if (q) updateSheetQuote(q);
  }
}

function schedulePoll() {
  clearTimeout(pollTimer);
  const ms = document.hidden ? POLL_HIDDEN_MS : POLL_MS;
  pollTimer = setTimeout(async () => {
    try { await refresh(); } catch (err) { console.warn('quote refresh failed', err); }
    schedulePoll();
  }, ms);
}

addForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const s = addInput.value.trim().toUpperCase();
  showAddError('');
  if (!s) return;
  if (!/^[A-Z0-9.^*=@-]{1,15}$/.test(s)) {
    showAddError('Use a ticker like AAPL, BTC-USD, CL=F, or ^TNX.');
    return;
  }
  if (symbols.includes(s)) {
    showAddError(s + ' is already on the list.');
    return;
  }
  if (symbols.length >= 40) {
    showAddError('Watchlist is full (40 symbols).');
    return;
  }
  try {
    const res = await fetch('/api/quotes?symbols=' + encodeURIComponent(s), { cache: 'no-store' });
    const data = await res.json();
    const q = data.quotes?.[0];
    if (!q?.ok) {
      showAddError(s + ' is unavailable. It was not added.');
      return;
    }
    symbols.push(q.symbol || s);
    saveWatchlist();
    addInput.value = '';
    await refresh();
  } catch {
    showAddError('Could not check that symbol right now.');
  }
});

resetBtn.addEventListener('click', async () => {
  symbols = [...DEFAULTS];
  saveWatchlist();
  showAddError('');
  await refresh();
});

rowsEl.addEventListener('click', (e) => {
  const rm = e.target.closest('[data-remove]');
  if (rm) {
    const s = rm.getAttribute('data-remove');
    symbols = symbols.filter((x) => x !== s);
    saveWatchlist();
    lastQuotes.delete(s);
    refresh();
    return;
  }
  const open = e.target.closest('[data-open]');
  if (open) openSheet(open.getAttribute('data-open'));
});

tapeEl.addEventListener('click', (e) => {
  const item = e.target.closest('[data-sym]');
  if (item) openSheet(item.getAttribute('data-sym'));
});

sheetClose.addEventListener('click', closeSheet);
overlay.addEventListener('click', (e) => {
  if (e.target === overlay) closeSheet();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !overlay.hidden) closeSheet();
});

function updateSheetQuote(q) {
  sheetTitle.textContent = q.symbol;
  sheetSub.textContent = q.name || '';
  if (!q.ok) {
    sheetPrice.textContent = 'unavailable';
    sheetPrice.className = 'sheet-price';
    return;
  }
  const dir = direction(q.change);
  sheetPrice.className = 'sheet-price ' + dir;
  sheetPrice.textContent = `${formatPrice(q)}  ${formatChange(q)}  ${formatPct(q.changePct)}`;
  const sx = document.getElementById('sheet-ext');
  if (sx) {
    if (q.ext && q.ext.price != null) {
      sx.className = 'sheet-ext ' + direction(q.ext.change);
      sx.textContent = `${extText(q)} · ${extFresh(q)}`;
      sx.hidden = false;
    } else {
      sx.hidden = true;
    }
  }
  renderStats(q, chartMeta);
}

function renderStats(q, chart) {
  const items = [
    ['OPEN', q?.ok ? formatPrice(q, q.open) : '—'],
    ['PREV CLOSE', q?.ok ? formatPrice(q, q.previousClose) : '—'],
    ['HIGH', q?.ok ? formatPrice(q, q.high) : '—'],
    ['LOW', q?.ok ? formatPrice(q, q.low) : '—'],
    ['VOLUME', q?.ok ? formatVolume(q.volume) : '—'],
    ['FRESHNESS', q?.ok ? freshnessLabel(q) : 'unavailable'],
    ...(q?.ok && q.ext && q.ext.price != null ? [[q.ext.kind === 'PRE' ? 'PRE-MARKET' : 'AFTER HOURS', extText(q).replace(/^(AH|PRE) /, '')]] : [['EXTENDED HRS', q?.ok && q.session ? 'none reported' : (q?.ok ? 'n/a (not in pre/post session)' : '—')]]),
    ['SOURCE', [...new Set([q?.source, chart?.source].filter(Boolean).flatMap((v) => v.split(' · ')))].join(' · ') || '—'],
  ];
  statsEl.innerHTML = items.map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHtml(v)}</dd></div>`).join('');
}

async function openSheet(symbol) {
  openSymbol = symbol;
  overlay.hidden = false;
  overlay.classList.remove('hidden');
  const q = lastQuotes.get(symbol) || { symbol, ok: false };
  updateSheetQuote(q);
  chartPoints = [];
  chartMeta = null;
  chartEmpty.classList.add('hidden');
  drawChart([]);
  try {
    const res = await fetch('/api/chart/' + encodeURIComponent(symbol), { cache: 'no-store' });
    const data = await res.json();
    if (openSymbol !== symbol) return;
    chartMeta = data.ok ? data : null;
    chartPoints = data.ok ? data.points || [] : [];
    if (!chartPoints.length) {
      chartEmpty.classList.remove('hidden');
      chartEmpty.textContent = 'Chart unavailable';
    } else {
      chartEmpty.classList.add('hidden');
    }
    drawChart(chartPoints, chartMeta);
    renderStats(lastQuotes.get(symbol) || q, chartMeta);
  } catch {
    if (openSymbol !== symbol) return;
    chartEmpty.classList.remove('hidden');
    chartEmpty.textContent = 'Chart unavailable';
  }
}

function closeSheet() {
  openSymbol = null;
  overlay.hidden = true;
  overlay.classList.add('hidden');
  crosshair.classList.add('hidden');
}

function drawChart(points, meta) {
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const wrap = canvas.parentElement;
  const w = Math.max(100, wrap.clientWidth);
  const h = Math.max(100, wrap.clientHeight);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!points.length) return;

  const pad = { l: 54, r: 12, t: 16, b: 24 };
  const prices = points.map((p) => p.p);
  let min = Math.min(...prices);
  let max = Math.max(...prices);
  const prev = meta?.previousClose;
  if (prev != null) {
    min = Math.min(min, prev);
    max = Math.max(max, prev);
  }
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const span = max - min;
  min -= span * 0.04;
  max += span * 0.04;
  const t0 = points[0].t;
  const t1 = points[points.length - 1].t;
  const xOf = (t) => pad.l + ((t - t0) / Math.max(1, t1 - t0)) * (w - pad.l - pad.r);
  const yOf = (p) => pad.t + (1 - (p - min) / (max - min)) * (h - pad.t - pad.b);

  ctx.strokeStyle = '#1a1a00';
  ctx.lineWidth = 1;
  ctx.font = '10px SF Mono, Menlo, Consolas, monospace';
  ctx.fillStyle = '#8a7a3c';
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const val = min + ((max - min) * i) / ticks;
    const y = yOf(val);
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(w - pad.r, y);
    ctx.stroke();
    const q = lastQuotes.get(openSymbol);
    const label = q ? formatPrice(q, val) : val.toFixed(2);
    ctx.fillText(label, 4, y + 3);
  }

  if (prev != null) {
    const y = yOf(prev);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = '#6e5a00';
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(w - pad.r, y);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const last = points[points.length - 1];
  // Fill under the line
  ctx.beginPath();
  points.forEach((pt, i) => {
    const x = xOf(pt.t);
    const y = yOf(pt.p);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.lineTo(xOf(last.t), h - pad.b);
  ctx.lineTo(xOf(points[0].t), h - pad.b);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 204, 0, 0.08)';
  ctx.fill();
  // Line: bright yellow for the regular session, dim for pre-market / after-hours
  let hasExt = false;
  for (let i = 1; i < points.length; i++) {
    const ext = points[i].x === 1;
    if (ext) hasExt = true;
    ctx.beginPath();
    ctx.moveTo(xOf(points[i - 1].t), yOf(points[i - 1].p));
    ctx.lineTo(xOf(points[i].t), yOf(points[i].p));
    ctx.strokeStyle = ext ? '#8a6d00' : '#ffcc00';
    ctx.lineWidth = ext ? 1.2 : 1.6;
    ctx.stroke();
  }
  if (hasExt) {
    ctx.fillStyle = '#8a6d00';
    ctx.fillText('dim = pre-market / after-hours', w - pad.r - 168, pad.t - 4);
  }

  ctx.fillStyle = '#ffcc00';
  ctx.beginPath();
  ctx.arc(xOf(last.t), yOf(last.p), 3, 0, Math.PI * 2);
  ctx.fill();

  const startLbl = formatAxisTime(t0);
  const endLbl = formatAxisTime(t1);
  ctx.fillStyle = '#8a7a3c';
  ctx.fillText(startLbl, pad.l, h - 6);
  ctx.fillText(endLbl, w - pad.r - ctx.measureText(endLbl).width, h - 6);

  canvas._chart = { xOf, yOf, points, pad, w, h };
}

function formatAxisTime(t) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(t));
}

function onChartPointer(ev) {
  const map = canvas._chart;
  if (!map || !map.points.length) {
    crosshair.classList.add('hidden');
    return;
  }
  const rect = canvas.getBoundingClientRect();
  const x = ev.clientX - rect.left;
  const { points, xOf, pad, w } = map;
  if (x < pad.l || x > w - pad.r) {
    crosshair.classList.add('hidden');
    return;
  }
  let best = points[0];
  let bestDist = Infinity;
  for (const pt of points) {
    const d = Math.abs(xOf(pt.t) - x);
    if (d < bestDist) {
      bestDist = d;
      best = pt;
    }
  }
  const q = lastQuotes.get(openSymbol) || { unit: 'usd' };
  const when = formatAxisTime(best.t) + ' PT';
  crosshair.textContent = `${formatPrice(q, best.p)}  ${when}`;
  crosshair.classList.remove('hidden');
}

canvas.addEventListener('pointermove', onChartPointer);
canvas.addEventListener('pointerdown', onChartPointer);
canvas.addEventListener('pointerleave', () => crosshair.classList.add('hidden'));

window.addEventListener('resize', () => {
  if (openSymbol) drawChart(chartPoints, chartMeta);
});

document.addEventListener('visibilitychange', () => {
  schedulePoll();
});

clockNow();
setInterval(clockNow, 1000);
refresh().catch((err) => console.warn('initial refresh failed', err)).finally(schedulePoll);

window.__symbols = () => symbols;
window.__openSymbol = () => openSymbol;


const SCALE_KEY = 'ticker-text-scale';
const TEXT_SCALES = [0.9, 1, 1.12, 1.24];
function currentScale() {
  const n = Number(localStorage.getItem(SCALE_KEY));
  return TEXT_SCALES.includes(n) ? n : 1;
}
function applyTextScale(n) {
  const v = TEXT_SCALES.includes(n) ? n : 1;
  document.documentElement.style.setProperty('--text-scale', String(v));
  localStorage.setItem(SCALE_KEY, String(v));
  const smaller = document.getElementById('text-smaller');
  const larger = document.getElementById('text-larger');
  if (smaller) smaller.disabled = v <= TEXT_SCALES[0];
  if (larger) larger.disabled = v >= TEXT_SCALES[TEXT_SCALES.length - 1];
}
applyTextScale(currentScale());
document.getElementById('text-smaller')?.addEventListener('click', () => {
  const i = TEXT_SCALES.indexOf(currentScale());
  applyTextScale(TEXT_SCALES[Math.max(0, i - 1)]);
});
document.getElementById('text-larger')?.addEventListener('click', () => {
  const i = TEXT_SCALES.indexOf(currentScale());
  applyTextScale(TEXT_SCALES[Math.min(TEXT_SCALES.length - 1, i + 1)]);
});
