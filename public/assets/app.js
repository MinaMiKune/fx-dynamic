/* FX Dynamic 客户端增强：SSE 实时更新 / Canvas 走势 / 服务端自选与提醒 */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  let boot = { rates: {}, board: [], ts: 0, asOf: null, source: 'init', ranges: [] };
  try {
    boot = JSON.parse($('#bootstrap').textContent);
  } catch (error) {
    console.warn('bootstrap 解析失败', error);
  }

  const state = {
    rates: boot.rates || {},
    ts: boot.ts || 0,
    asOf: boot.asOf || null,
    board: boot.board || [],
    from: 'USD',
    to: 'CNY',
    amount: 100,
    range: '30D',
    watch: new Set(),
    nextPollAt: 0,
    es: null,
    theme: document.documentElement.getAttribute('data-theme') || 'dark',
  };

  /* ---------------- 工具 ---------------- */

  const NAMES = {};
  for (const option of $$('#from option')) {
    const [code, name] = option.textContent.split('·').map((part) => part.trim());
    if (code && name) NAMES[code] = name;
  }

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));

  const decimals = (rate) => {
    const abs = Math.abs(rate);
    if (abs >= 100) return 2;
    if (abs >= 10) return 3;
    if (abs >= 1) return 4;
    if (abs >= 0.1) return 5;
    return 6;
  };

  const fmtRate = (rate) => {
    if (!Number.isFinite(rate)) return '—';
    const digits = decimals(rate);
    return rate.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  };

  const fmtAmount = (value) => {
    if (!Number.isFinite(value)) return '—';
    const digits = Math.abs(value) >= 1000 ? 2 : Math.abs(value) >= 1 ? 2 : 4;
    return value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  };

  const fmtPct = (pct) => (Number.isFinite(pct) ? `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%` : '—');

  const cross = (rates, base, quote) => {
    if (!rates) return null;
    if (base === quote) return 1;
    const f = base === 'USD' ? 1 : rates[base];
    const t = quote === 'USD' ? 1 : rates[quote];
    if (!Number.isFinite(f) || !Number.isFinite(t) || f <= 0 || t <= 0) return null;
    return t / f;
  };

  const hhmm = (ts) => {
    if (!ts) return '—';
    return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  };

  const mmdd = (ts) => {
    if (!ts) return '—';
    return new Date(ts).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }).replace(/\//g, '-');
  };

  const ymd = (ts) => {
    if (!ts) return '—';
    const d = new Date(ts);
    return `${d.getFullYear()}-${mmdd(ts)}`;
  };

  const toast = ({ title, text = '', kind = '' }) => {
    const stack = $('#toasts');
    if (!stack) return;
    const node = document.createElement('div');
    node.className = `toast ${kind ? `is-${kind}` : ''}`;
    node.innerHTML = `<div class="toast-body"><div class="toast-title">${esc(title)}</div>${
      text ? `<div class="toast-text">${esc(text)}</div>` : ''
    }</div>`;
    stack.appendChild(node);
    setTimeout(() => {
      node.classList.add('out');
      setTimeout(() => node.remove(), 260);
    }, 5200);
  };

  const flash = (node, direction) => {
    if (!node || !direction) return;
    node.classList.remove('flash-up', 'flash-down');
    void node.offsetWidth;
    node.classList.add(direction === 'up' ? 'flash-up' : 'flash-down');
  };

  /* ---------------- 转换器 ---------------- */

  const amountEl = $('#amount');
  const resultEl = $('#result');
  const rateLineEl = $('#rateLine');
  const fromEl = $('#from');
  const toEl = $('#to');
  const favBtn = $('#favBtn');

  const pairKey = (base, quote) => `${base}/${quote}`;

  function compute() {
    const rate = cross(state.rates, state.from, state.to);
    if (!rate) {
      resultEl.textContent = '—';
      rateLineEl.textContent = `1 ${state.from} = — ${state.to}`;
      return;
    }
    const value = state.amount * rate;
    resultEl.textContent = fmtAmount(value);
    rateLineEl.textContent = state.from === state.to
      ? '同一币种'
      : `1 ${state.from} = ${fmtRate(rate)} ${state.to}`;
  }

  function syncFav() {
    const active = state.watch.has(pairKey(state.from, state.to));
    favBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    favBtn.title = active ? '取消收藏当前货币对' : '收藏当前货币对';
  }

  function setPair(base, quote, { silent = false } = {}) {
    // 冷启动/降级时下拉可能没有该币种（比如自选里存的、当前源没返回），补一个 option
    ensureOption(fromEl, base);
    ensureOption(toEl, quote);
    state.from = base;
    state.to = quote;
    fromEl.value = base;
    toEl.value = quote;
    compute();
    syncFav();
    chart.base = base;
    chart.quote = quote;
    updateChartTitle();
    if (!silent) loadChart();
  }

  function ensureOption(select, code) {
    if (!select || !code) return;
    if (Array.from(select.options).some((option) => option.value === code)) return;
    const option = document.createElement('option');
    option.value = code;
    option.textContent = NAMES[code] ? `${code} · ${NAMES[code]}` : code;
    const group = select.querySelector('optgroup[label="全部"]');
    (group || select).appendChild(option);
  }

  /** 上游回来新币种时把四个下拉补齐，避免选项与数据不一致 */
  function syncCurrencyOptions(rates) {
    const codes = Object.keys(rates || {});
    if (!codes.length) return;
    for (const select of [fromEl, toEl, $('#alertFrom'), $('#alertTo')]) {
      for (const code of codes) ensureOption(select, code);
    }
  }

  function readAmount() {
    const raw = amountEl.value.replace(/[^\d.]/g, '');
    const value = Number.parseFloat(raw);
    state.amount = Number.isFinite(value) && value >= 0 ? value : 0;
  }

  amountEl.addEventListener('input', () => {
    readAmount();
    compute();
  });
  amountEl.addEventListener('blur', () => {
    amountEl.value = state.amount ? String(state.amount) : '0';
  });

  fromEl.addEventListener('change', () => {
    setPair(fromEl.value, state.to);
  });
  toEl.addEventListener('change', () => {
    setPair(state.from, toEl.value);
  });

  $('#swap').addEventListener('click', () => {
    const { from, to, amount } = state;
    setPair(to, from);
    state.amount = Number.parseFloat(resultEl.textContent.replace(/,/g, '')) || amount;
    amountEl.value = String(Math.round(state.amount * 100) / 100);
    compute();
  });

  favBtn.addEventListener('click', async () => {
    const key = pairKey(state.from, state.to);
    const active = state.watch.has(key);
    try {
      if (active) {
        const res = await fetch('/api/watch', {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ base: state.from, quote: state.to }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '操作失败');
        renderWatch(data.items || []);
        toast({ title: '已取消收藏', text: key, kind: 'ok' });
      } else {
        const res = await fetch('/api/watch', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ base: state.from, quote: state.to }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '操作失败');
        renderWatch(data.items || []);
        toast({ title: '已加入自选', text: `${key} · 服务端已保存`, kind: 'ok' });
      }
    } catch (error) {
      toast({ title: '操作失败', text: error.message, kind: 'error' });
    }
  });

  /* ---------------- 行情板 ---------------- */

  function sparkGeometry(values, width = 100, height = 26) {
    if (!values || values.length < 2) return null;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || Math.abs(max) * 1e-6 || 1;
    const step = width / (values.length - 1);
    const pts = values.map((value, index) => [
      Number((index * step).toFixed(2)),
      Number((height - 2 - ((value - min) / span) * (height - 4)).toFixed(2)),
    ]);
    const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
    return { line, area: `${line} L${width} ${height} L0 ${height} Z`, last: pts[pts.length - 1] };
  }

  function dirClass(pct) {
    if (!Number.isFinite(pct)) return 'flat';
    if (pct > 0) return 'up';
    if (pct < 0) return 'down';
    return 'flat';
  }

  function updateTile(tile, item) {
    if (!tile || !item) return;
    const dir = dirClass(item.pct);
    const rateEl = tile.querySelector('[data-role="rate"]');
    const deltaEl = tile.querySelector('[data-role="delta"]');
    const previous = rateEl.dataset.value ? Number(rateEl.dataset.value) : null;
    const next = Number(item.rate);
    if (Number.isFinite(previous) && Number.isFinite(next) && Math.abs(previous - next) > 1e-12) {
      flash(rateEl, next > previous ? 'up' : 'down');
    }
    rateEl.textContent = fmtRate(next);
    rateEl.dataset.value = String(next);
    rateEl.className = `tile-rate ${dir}`;
    deltaEl.textContent = fmtPct(item.pct);
    deltaEl.className = `delta ${dir}`;
    tile.classList.remove('up', 'down');
    if (dir !== 'flat') tile.classList.add(dir);

    const spark = sparkGeometry(item.spark);
    const svg = tile.querySelector('.spark');
    if (spark && svg) {
      const line = svg.querySelector('.spark-line');
      const area = svg.querySelector('.spark-area');
      const dot = svg.querySelector('.spark-dot');
      if (line) line.setAttribute('d', spark.line);
      if (area) area.setAttribute('d', spark.area);
      if (dot) {
        dot.setAttribute('cx', spark.last[0]);
        dot.setAttribute('cy', spark.last[1]);
      }
    }
  }

  function renderBoard(items) {
    const map = new Map(items.map((item) => [pairKey(item.base, item.quote), item]));
    for (const tile of $$('#board .tile')) {
      const item = map.get(pairKey(tile.dataset.base, tile.dataset.quote));
      if (item) updateTile(tile, item);
    }
  }

  /* ---------------- 自选 ---------------- */

  function watchRow(item) {
    const dir = dirClass(item.pct);
    return `<li class="watch-row" data-base="${item.base}" data-quote="${item.quote}">
      <button class="watch-main" type="button" data-role="pick">
        <span class="watch-pair">${item.base}<i>/</i>${item.quote}</span>
        <span class="watch-name">${esc(NAMES[item.base] || '')}/${esc(NAMES[item.quote] || '')}</span>
      </button>
      <span class="watch-rate ${dir}" data-role="rate">${fmtRate(item.rate)}</span>
      <span class="watch-delta ${dir}" data-role="delta">${fmtPct(item.pct)}</span>
      <button class="icon-x" type="button" data-role="remove" aria-label="移除 ${item.base}/${item.quote}">×</button>
    </li>`;
  }

  function renderWatch(items) {
    state.watch = new Set(items.map((item) => pairKey(item.base, item.quote)));
    const list = $('#watchList');
    list.innerHTML = items.length
      ? items.map(watchRow).join('')
      : '<li class="empty">还没有自选，点转换卡片左下角的星标添加</li>';
    const pill = document.querySelector('.watch .pill-soft');
    if (pill) pill.textContent = `${items.length} 组`;
    syncFav();
  }

  async function refreshWatch() {
    try {
      const res = await fetch('/api/watch');
      if (!res.ok) return;
      const data = await res.json();
      renderWatch(data.items || []);
    } catch {
      /* 网络抖动忽略 */
    }
  }

  $('#watchList').addEventListener('click', async (event) => {
    const row = event.target.closest('.watch-row');
    if (!row) return;
    const base = row.dataset.base;
    const quote = row.dataset.quote;
    if (event.target.closest('[data-role="remove"]')) {
      try {
        const res = await fetch('/api/watch', {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ base, quote }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '删除失败');
        renderWatch(data.items || []);
      } catch (error) {
        toast({ title: '删除失败', text: error.message, kind: 'error' });
      }
      return;
    }
    if (event.target.closest('[data-role="pick"]')) {
      setPair(base, quote);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  /* ---------------- 提醒 ---------------- */

  function alertRow(alert) {
    const triggered = Boolean(alert.triggered_at);
    const rate = Number.isFinite(alert.last_rate) ? alert.last_rate : alert.trigger_rate;
    const when = triggered ? alert.triggered_at : alert.created_at;
    return `<li class="alert-row${triggered ? ' is-triggered' : ''}" data-id="${alert.id}"
        data-base="${alert.base}" data-quote="${alert.quote}" data-dir="${alert.dir}" data-target="${alert.target}">
      <span class="alert-dot" aria-hidden="true"></span>
      <div class="alert-main">
        <div class="alert-line">
          <b>${alert.base}/${alert.quote}</b>
          <span class="alert-cond">${alert.dir === 'above' ? '≥' : '≤'} ${fmtRate(alert.target)}</span>
          <span class="badge ${triggered ? 'badge-hit' : 'badge-idle'}">${triggered ? '已触发' : '监控中'}</span>
        </div>
        <div class="alert-sub muted">当前 ${fmtRate(rate)} · ${
          triggered ? `触发于 ${hhmm(when)}` : `创建于 ${mmdd(when)} ${hhmm(when)}`
        }</div>
      </div>
      ${triggered ? '<button class="text-btn" type="button" data-role="rearm">重新启用</button>'
        : '<span class="alert-live" aria-hidden="true"></span>'}
      <button class="icon-x" type="button" data-role="delete" aria-label="删除提醒">×</button>
    </li>`;
  }

  function renderAlerts(items) {
    const list = $('#alertList');
    list.innerHTML = items.length ? items.map(alertRow).join('') : '<li class="empty">暂无提醒</li>';
  }

  async function refreshAlerts() {
    try {
      const res = await fetch('/api/alerts');
      if (!res.ok) return;
      const data = await res.json();
      renderAlerts(data.items || []);
    } catch {
      /* 忽略 */
    }
  }

  $('#alertToggle').addEventListener('click', () => {
    const form = $('#alertForm');
    form.hidden = !form.hidden;
    if (!form.hidden) {
      $('#alertFrom').value = state.from;
      $('#alertTo').value = state.to;
      const rate = cross(state.rates, state.from, state.to);
      $('#alertHint').textContent = `1 ${state.from} = ${fmtRate(rate)} ${state.to}`;
      $('#alertValue').focus();
    }
  });

  $('#alertForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const base = $('#alertFrom').value;
    const quote = $('#alertTo').value;
    const dir = $('#alertDir').value;
    const target = Number.parseFloat($('#alertValue').value);

    if (!Number.isFinite(target) || target <= 0) {
      toast({ title: '目标汇率不合法', text: '请输入大于 0 的数字', kind: 'error' });
      return;
    }
    if (base === quote) {
      toast({ title: '货币对不合法', text: '源货币与目标货币不能相同', kind: 'error' });
      return;
    }

    const button = event.submitter || $('#alertForm .btn-primary');
    button.disabled = true;
    try {
      const res = await fetch('/api/alerts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ base, quote, dir, target }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '创建失败');
      $('#alertForm').hidden = true;
      $('#alertValue').value = '';
      await refreshAlerts();
      toast({
        title: data.triggered ? '提醒已创建 · 条件已满足' : '提醒已创建',
        text: `${base}/${quote} ${dir === 'above' ? '≥' : '≤'} ${fmtRate(target)}${data.triggered ? ' · 已立即触发' : ' · 服务端持续监控'}`,
        kind: data.triggered ? 'hit' : 'ok',
      });
      if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
    } catch (error) {
      toast({ title: '创建失败', text: error.message, kind: 'error' });
    } finally {
      button.disabled = false;
    }
  });

  $('#alertList').addEventListener('click', async (event) => {
    const row = event.target.closest('.alert-row');
    if (!row) return;
    const id = row.dataset.id;
    if (event.target.closest('[data-role="delete"]')) {
      try {
        const res = await fetch(`/api/alerts/${id}`, { method: 'DELETE' });
        if (!res.ok) throw new Error('删除失败');
        await refreshAlerts();
      } catch (error) {
        toast({ title: '删除失败', text: error.message, kind: 'error' });
      }
      return;
    }
    if (event.target.closest('[data-role="rearm"]')) {
      try {
        const res = await fetch(`/api/alerts/${id}/rearm`, { method: 'POST' });
        if (!res.ok) throw new Error('操作失败');
        await refreshAlerts();
        toast({ title: '已重新启用', kind: 'ok' });
      } catch (error) {
        toast({ title: '操作失败', text: error.message, kind: 'error' });
      }
    }
  });

  /* ---------------- 走势图 ---------------- */

  const chart = {
    canvas: $('#chart'),
    ctx: null,
    tooltip: null,
    data: null,
    base: 'USD',
    quote: 'CNY',
    range: '30D',
    hover: null,
    geometry: null,
    reqId: 0,
  };
  chart.ctx = chart.canvas.getContext('2d');

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function updateChartTitle() {
    $('#chartTitle').textContent = `${chart.base}/${chart.quote} 走势`;
  }

  async function loadChart() {
    const reqId = ++chart.reqId;
    const empty = $('#chartEmpty');
    empty.hidden = true;
    empty.textContent = '加载中…';
    try {
      const res = await fetch(`/api/history?base=${chart.base}&quote=${chart.quote}&range=${chart.range}`);
      const data = await res.json();
      if (reqId !== chart.reqId) return;
      if (!res.ok) throw new Error(data.error || '加载失败');
      chart.data = data;
      if (!data.points || data.points.length < 2) {
        empty.hidden = false;
        empty.textContent = data.note || '该货币对暂无历史数据，采集会随时间积累';
      }
      drawChart();
    } catch (error) {
      if (reqId !== chart.reqId) return;
      chart.data = null;
      empty.hidden = false;
      empty.textContent = `走势加载失败：${error.message}`;
      drawChart();
      renderChartStats(null);
    }
  }

  let statsKey = '';

  function renderChartStats(data) {
    const box = $('#chartStats');
    // 鼠标移动会重绘，统计条内容没变就别重排 DOM
    const key = data?.stats
      ? `${chart.range}|${data.base}${data.quote}|${data.stats.points}|${data.stats.last}|${data.stats.pct}|${data.source}|${data.note || ''}`
      : 'none';
    if (key === statsKey) return;
    statsKey = key;
    if (!data || !data.stats) {
      box.innerHTML = '<span class="muted">暂无统计</span>';
      $('#chartSub').textContent = '—';
      return;
    }
    const { stats } = data;
    const dir = dirClass(stats.pct);
    box.innerHTML = `
      <span>起始 <b>${fmtRate(stats.first)}</b></span>
      <span>最新 <b>${fmtRate(stats.last)}</b></span>
      <span class="${dir}">区间 <b class="${dir}">${fmtPct(stats.pct)}</b></span>
      <span>最高 <b>${fmtRate(stats.high)}</b></span>
      <span>最低 <b>${fmtRate(stats.low)}</b></span>
      <span>样本 <b>${stats.points}</b> 点 · ${data.source === 'ecb' ? 'ECB 日线' : data.source === 'live' ? '盘中快照' : '本站时序库'}</span>`;
    const span = chart.range === '1Y'
      ? `${ymd(stats.from)} – ${ymd(stats.to)}`
      : chart.range === '1D'
        ? `${mmdd(stats.from)} ${hhmm(stats.from)} – ${hhmm(stats.to)}`
        : `${mmdd(stats.from)} – ${mmdd(stats.to)}`;
    $('#chartSub').textContent = data.note ? data.note : `${chart.range} · ${span}`;
  }

  function drawChart() {
    const canvas = chart.canvas;
    const ctx = chart.ctx;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const points = chart.data?.points || [];
    renderChartStats(chart.data);
    if (points.length < 2) return;

    const w = rect.width;
    const h = rect.height;
    const pad = { top: 16, right: 58, bottom: 26, left: 10 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;

    const t0 = points[0].t;
    const t1 = points[points.length - 1].t;
    const spanT = t1 - t0 || 1;
    const values = points.map((point) => point.rate);
    const rawMin = Math.min(...values);
    const rawMax = Math.max(...values);
    const padY = (rawMax - rawMin) * 0.12 || Math.abs(rawMax) * 0.002 || 0.001;
    const min = rawMin - padY;
    const max = rawMax + padY;

    const xOf = (t) => pad.left + ((t - t0) / spanT) * plotW;
    const yOf = (v) => pad.top + (1 - (v - min) / (max - min)) * plotH;

    const up = values[values.length - 1] >= values[0];
    const lineColor = up ? cssVar('--up') : cssVar('--down');
    const gridColor = cssVar('--line');
    const mutedColor = cssVar('--muted');
    const textColor = cssVar('--text');

    // 网格与右侧刻度
    ctx.font = '11px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i += 1) {
      const value = min + ((max - min) * i) / 4;
      const y = yOf(value);
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();
      ctx.fillStyle = mutedColor;
      ctx.fillText(fmtRate(value), w - pad.right + 8, y);
    }

    // 面积
    const gradient = ctx.createLinearGradient(0, pad.top, 0, h - pad.bottom);
    gradient.addColorStop(0, hexToRgba(lineColor, 0.26));
    gradient.addColorStop(1, hexToRgba(lineColor, 0));
    ctx.beginPath();
    points.forEach((point, index) => {
      const x = xOf(point.t);
      const y = yOf(point.rate);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.lineTo(xOf(points[points.length - 1].t), h - pad.bottom);
    ctx.lineTo(xOf(points[0].t), h - pad.bottom);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();

    // 折线
    ctx.beginPath();
    points.forEach((point, index) => {
      const x = xOf(point.t);
      const y = yOf(point.rate);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();

    // 末端点
    const last = points[points.length - 1];
    ctx.beginPath();
    ctx.arc(xOf(last.t), yOf(last.rate), 3.2, 0, Math.PI * 2);
    ctx.fillStyle = lineColor;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(xOf(last.t), yOf(last.rate), 6.5, 0, Math.PI * 2);
    ctx.fillStyle = hexToRgba(lineColor, 0.18);
    ctx.fill();

    // 时间刻度
    ctx.fillStyle = mutedColor;
    ctx.textAlign = 'center';
    const ticks = 4;
    for (let i = 0; i <= ticks; i += 1) {
      const index = Math.round((points.length - 1) * (i / ticks));
      const point = points[index];
      if (!point) continue;
      const x = xOf(point.t);
      const label = chart.range === '1D'
        ? hhmm(point.t)
        : mmdd(point.t);
      ctx.fillText(label, Math.min(Math.max(x, pad.left + 16), w - pad.right - 16), h - pad.bottom + 14);
    }

    // 悬停
    const geometry = points.map((point) => ({
      x: xOf(point.t),
      y: yOf(point.rate),
      t: point.t,
      rate: point.rate,
    }));
    chart.geometry = geometry;

    if (chart.hover != null && geometry[chart.hover]) {
      const hit = geometry[chart.hover];
      ctx.strokeStyle = hexToRgba(lineColor, 0.5);
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(hit.x, pad.top);
      ctx.lineTo(hit.x, h - pad.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(hit.x, hit.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = lineColor;
      ctx.fill();
      ctx.strokeStyle = cssVar('--bg');
      ctx.lineWidth = 2;
      ctx.stroke();

      const tip = chart.tooltip;
      const label = chart.range === '1D'
        ? `${mmdd(hit.t)} ${hhmm(hit.t)}`
        : chart.range === '1Y' ? ymd(hit.t) : mmdd(hit.t);
      tip.innerHTML = `<span class="tip-time">${label}</span><span class="tip-value" style="color:${lineColor}">${fmtRate(hit.rate)}</span>`;
      tip.hidden = false;
      const tipW = tip.offsetWidth || 120;
      const left = Math.min(Math.max(hit.x - tipW / 2, 6), w - tipW - 6);
      tip.style.transform = `translate(${left}px, ${Math.max(hit.y - 52, 4)}px)`;
    } else if (chart.tooltip) {
      chart.tooltip.hidden = true;
    }
  }

  function hexToRgba(color, alpha) {
    const value = color.trim();
    if (value.startsWith('#')) {
      const hex = value.length === 4
        ? value.slice(1).split('').map((ch) => ch + ch).join('')
        : value.slice(1);
      const num = Number.parseInt(hex, 16);
      const r = (num >> 16) & 255;
      const g = (num >> 8) & 255;
      const b = num & 255;
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    if (value.startsWith('rgb')) {
      const parts = value.replace(/rgba?\(|\)/g, '').split(',').map((part) => part.trim());
      return `rgba(${parts[0]}, ${parts[1]}, ${parts[2]}, ${alpha})`;
    }
    return `rgba(76, 141, 255, ${alpha})`;
  }

  function ensureTooltip() {
    if (chart.tooltip) return chart.tooltip;
    const tip = document.createElement('div');
    tip.className = 'chart-tip';
    tip.hidden = true;
    $('.chart-wrap').appendChild(tip);
    chart.tooltip = tip;
    return tip;
  }

  chart.canvas.addEventListener('mousemove', (event) => {
    if (!chart.geometry || !chart.geometry.length) return;
    const rect = chart.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    let nearest = 0;
    let best = Infinity;
    chart.geometry.forEach((point, index) => {
      const distance = Math.abs(point.x - x);
      if (distance < best) {
        best = distance;
        nearest = index;
      }
    });
    if (chart.hover !== nearest) {
      chart.hover = nearest;
      ensureTooltip();
      drawChart();
    }
  });

  chart.canvas.addEventListener('mouseleave', () => {
    chart.hover = null;
    if (chart.tooltip) chart.tooltip.hidden = true;
    drawChart();
  });

  $('#ranges').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-range]');
    if (!button) return;
    chart.range = button.dataset.range;
    $$('#ranges button').forEach((item) => item.setAttribute('aria-selected', item === button ? 'true' : 'false'));
    loadChart();
  });

  /* ---------------- SSE ---------------- */

  function setLive(stateName, text) {
    const pill = $('#livePill');
    pill.dataset.state = stateName;
    $('#liveText').textContent = text;
  }

  function applySnapshot(data) {
    if (data.rates && Object.keys(data.rates).length) {
      state.rates = data.rates;
      state.ts = data.ts;
      state.asOf = data.asOf;
      syncCurrencyOptions(state.rates);
      // 首屏在下游数据就绪前渲染，下拉会是空的：这里补默认对，否则 UI 永远算不出结果
      if (!state.from || !Number.isFinite(cross(state.rates, state.from, state.to))) {
        const codes = Object.keys(state.rates);
        const base = codes.includes('USD') ? 'USD' : codes[0];
        const quote = codes.includes('CNY') && base !== 'CNY' ? 'CNY' : codes.find((code) => code !== base) || base;
        setPair(base, quote, { silent: Boolean(chart.data) });
      }
      compute();
    }
    if (data.nextPollAt) state.nextPollAt = data.nextPollAt;
    if (data.board) {
      state.board = data.board;
      renderBoard(data.board);
    }
    if (data.source) {
      $('#sourcePill').textContent = data.source;
    }
    $('#updatedAt').textContent = hhmm(state.ts);
  }

  let reconnecting = false;

  function connect() {
    if (!('EventSource' in window)) {      setLive('open', '轮询模式');
      setInterval(async () => {
        const res = await fetch('/api/rates');
        applySnapshot(await res.json());
      }, 60_000);
      return;
    }
    setLive('connecting', '连接中');
    const es = new EventSource('/api/stream');
    state.es = es;

    es.addEventListener('open', () => setLive('open', '实时连接'));

    es.addEventListener('hello', (event) => {
      const data = JSON.parse(event.data);
      applySnapshot(data);
      setLive('open', '实时连接');
      if (typeof data.clients === 'number') $('#clientCount').textContent = data.clients;
    });

    es.addEventListener('rates', (event) => {
      const data = JSON.parse(event.data);
      applySnapshot(data);
      setLive('open', '实时连接');
      refreshWatch();
      refreshAlerts();
      if (chart.data) loadChart();
    });

    es.addEventListener('status', (event) => {
      const data = JSON.parse(event.data);
      setLive('lost', '上游异常');
      if (data.nextPollAt) state.nextPollAt = data.nextPollAt;
      if (data.error) toast({ title: '上游抓取失败', text: data.error, kind: 'error' });
    });

    es.addEventListener('alert', (event) => {
      const data = JSON.parse(event.data);
      const pair = `${data.base}/${data.quote}`;
      const text = `${pair} ${data.dir === 'above' ? '已涨至' : '已跌至'} ${fmtRate(data.rate)}（条件 ${data.dir === 'above' ? '≥' : '≤'} ${fmtRate(data.target)}）`;
      toast({ title: '到价提醒触发', text, kind: 'hit' });
      refreshAlerts();
      if ('Notification' in window && Notification.permission === 'granted') {
        try {
          new Notification(`到价提醒 · ${pair}`, { body: text, tag: `fx-alert-${data.id}` });
        } catch {
          /* 部分环境不支持 */
        }
      }
    });

    es.addEventListener('error', () => {
      if (es.readyState === EventSource.CLOSED) {
        setLive('lost', '连接断开');
        // 只允许一个重连定时器，否则连续 error 会叠出多条 SSE 连接
        if (reconnecting) return;
        reconnecting = true;
        setTimeout(() => {
          reconnecting = false;
          connect();
        }, 5000);
      } else {
        setLive('connecting', '重连中');
      }
    });
  }

  /* ---------------- 主题与倒计时 ---------------- */

  $('#themeBtn').addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    try {
      localStorage.setItem('fx:theme', state.theme);
    } catch {
      /* 隐私模式忽略 */
    }
    drawChart();
  });

  function tickCountdown() {
    const target = state.nextPollAt;
    if (!target) {
      $('#nextPoll').textContent = '—';
      return;
    }
    const left = Math.max(0, target - Date.now());
    const minutes = Math.floor(left / 60_000);
    const seconds = Math.floor((left % 60_000) / 1000);
    $('#nextPoll').textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  /* ---------------- 启动 ---------------- */

  function init() {
    state.from = fromEl.value;
    state.to = toEl.value;
    readAmount();
    chart.base = state.from;
    chart.quote = state.to;

    // 服务端已渲染自选，这里同步到内存
    state.watch = new Set(
      $$('#watchList .watch-row').map((row) => pairKey(row.dataset.base, row.dataset.quote)),
    );

    syncFav();
    compute();
    updateChartTitle();
    renderBoard(state.board);
    ensureTooltip();
    loadChart();
    connect();
    tickCountdown();
    setInterval(tickCountdown, 1000);

    let resizeTimer;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(drawChart, 150);
    });
  }

  init();
})();
