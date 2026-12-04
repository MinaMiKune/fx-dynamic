import { config } from './config.js';
import { POPULAR, formatPct, formatRate, nameOf, pairLabel } from './currency.js';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

const TZ = 'Asia/Shanghai';
const timeFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
});
const dateTimeFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TZ, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});

export const hhmm = (ts) => (ts ? `${timeFmt.format(new Date(ts))}` : '—');
export const mmddhhmm = (ts) => (ts ? `${dateTimeFmt.format(new Date(ts))}` : '—');

export function humanUptime(ms) {
  if (!ms || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d} 天 ${h} 小时`;
  if (h) return `${h} 小时 ${m} 分`;
  return `${m} 分 ${s % 60} 秒`;
}

function sparkPath(values, width = 100, height = 26) {
  if (!values || values.length < 2) return '';
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || Math.abs(max) * 1e-6 || 1;
  const step = width / (values.length - 1);
  const points = values.map((value, index) => {
    const x = index * step;
    const y = height - 2 - ((value - min) / span) * (height - 4);
    return [Number(x.toFixed(2)), Number(y.toFixed(2))];
  });
  const line = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  const area = `${line} L${width} ${height} L0 ${height} Z`;
  return { line, area, last: points[points.length - 1] };
}

function currencyOptions(codes, selected = 'USD') {
  const popular = POPULAR.filter((code) => codes.includes(code));
  const rest = codes.filter((code) => !popular.includes(code)).sort();
  const option = (code) =>
    `<option value="${esc(code)}"${code === selected ? ' selected' : ''}>${esc(code)} · ${esc(nameOf(code))}</option>`;
  return [
    `<optgroup label="常用">${popular.map(option).join('')}</optgroup>`,
    `<optgroup label="全部">${rest.map(option).join('')}</optgroup>`,
  ].join('');
}

function boardTile(item) {
  const up = (item.pct ?? 0) > 0;
  const down = (item.pct ?? 0) < 0;
  const dir = up ? 'up' : down ? 'down' : 'flat';
  const spark = sparkPath(item.spark);
  const sparkSvg = spark
    ? `<svg class="spark" viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true">
         <path class="spark-area" d="${spark.area}"/>
         <path class="spark-line" d="${spark.line}"/>
         <circle class="spark-dot" cx="${spark.last[0]}" cy="${spark.last[1]}" r="1.8"/>
       </svg>`
    : '<svg class="spark" viewBox="0 0 100 26" aria-hidden="true"></svg>';

  return `<article class="tile" data-base="${esc(item.base)}" data-quote="${esc(item.quote)}">
    <header class="tile-head">
      <span class="pair">${esc(item.base)}<i>/</i>${esc(item.quote)}</span>
      <span class="pair-name">${esc(nameOf(item.base))}/${esc(nameOf(item.quote))}</span>
    </header>
    <div class="tile-rate ${dir}" data-role="rate">${formatRate(item.rate, item.quote)}</div>
    <div class="tile-foot">
      <span class="delta ${dir}" data-role="delta">${item.pct == null ? '—' : formatPct(item.pct)}</span>
      ${sparkSvg}
    </div>
  </article>`;
}

function watchRow(item) {
  const up = (item.pct ?? 0) > 0;
  const down = (item.pct ?? 0) < 0;
  const dir = up ? 'up' : down ? 'down' : 'flat';
  return `<li class="watch-row" data-base="${esc(item.base)}" data-quote="${esc(item.quote)}">
    <button class="watch-main" type="button" data-role="pick">
      <span class="watch-pair">${esc(item.base)}<i>/</i>${esc(item.quote)}</span>
      <span class="watch-name">${esc(nameOf(item.base))}/${esc(nameOf(item.quote))}</span>
    </button>
    <span class="watch-rate ${dir}" data-role="rate">${formatRate(item.rate, item.quote)}</span>
    <span class="watch-delta ${dir}" data-role="delta">${item.pct == null ? '—' : formatPct(item.pct)}</span>
    <button class="icon-x" type="button" data-role="remove" aria-label="移除 ${esc(item.base)}/${esc(item.quote)}">×</button>
  </li>`;
}

function alertRow(alert) {
  const triggered = Boolean(alert.triggered_at);
  const raw = alert.last_rate ?? alert.trigger_rate;
  const rate = Number.isFinite(raw) ? raw : null;
  const rateText = rate == null ? '—' : formatRate(rate, alert.quote);
  return `<li class="alert-row${triggered ? ' is-triggered' : ''}" data-id="${alert.id}"
      data-base="${esc(alert.base)}" data-quote="${esc(alert.quote)}" data-dir="${esc(alert.dir)}" data-target="${esc(alert.target)}">
    <span class="alert-dot" aria-hidden="true"></span>
    <div class="alert-main">
      <div class="alert-line">
        <b>${esc(alert.base)}/${esc(alert.quote)}</b>
        <span class="alert-cond">${alert.dir === 'above' ? '≥' : '≤'} ${formatRate(alert.target, alert.quote)}</span>
        <span class="badge ${triggered ? 'badge-hit' : 'badge-idle'}">${triggered ? '已触发' : '监控中'}</span>
      </div>
      <div class="alert-sub muted">
        当前 ${rateText} · ${triggered ? `触发于 ${mmddhhmm(alert.triggered_at)}` : `创建于 ${mmddhhmm(alert.created_at)}`}
      </div>
    </div>
    ${triggered
      ? `<button class="text-btn" type="button" data-role="rearm">重新启用</button>`
      : '<span class="alert-live" aria-hidden="true"></span>'}
    <button class="icon-x" type="button" data-role="delete" aria-label="删除提醒">×</button>
  </li>`;
}

export function renderPage({ snapshot, board, watch, alerts, storeStats, device }) {
  const currencies = Object.keys(snapshot.rates || {});
  const opts = (selected) => currencyOptions(currencies, selected);

  const from = snapshot.rates?.USD ? 'USD' : currencies[0] || 'USD';
  const to = currencies.includes('CNY') ? 'CNY' : currencies[1] || 'EUR';
  const statusText = snapshot.ok
    ? `实时 · ${snapshot.currencyCount} 个币种`
    : snapshot.error
      ? '上游异常，展示最近一次数据'
      : '初始化中';

  const bootstrap = JSON.stringify({
    ts: snapshot.ts,
    asOf: snapshot.asOf,
    source: snapshot.source,
    ok: snapshot.ok,
    rates: snapshot.rates || {},
    board,
    ranges: config.ranges.map((item) => item.key),
  }).replace(/</g, '\\u003c');

  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>汇率转换 · FX Live</title>
<meta name="description" content="服务端渲染 + SQLite 时序库 + SSE 实时推送的汇率转换站，支持任意币种对走势、服务端自选与到价提醒。">
<meta name="theme-color" content="#070a12">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%233b82f6'/%3E%3Cpath d='M8 12h12l-3.4-3.4M24 20H12l3.4 3.4' stroke='%23fff' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round' fill='none'/%3E%3C/svg%3E">
<script>
(function () {
  try {
    var t = localStorage.getItem('fx:theme') || 'dark';
    document.documentElement.setAttribute('data-theme', t === 'light' ? 'light' : 'dark');
  } catch (e) { /* 保持默认深色 */ }
})();
</script>
<link rel="stylesheet" href="/assets/app.css">
</head>
<body>
<div class="aurora" aria-hidden="true"><span></span><span></span></div>

<header class="topbar">
  <div class="brand">
    <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="currentColor" opacity=".16"/>
      <path d="M8 12h12l-3.4-3.4M24 20H12l3.4 3.4" stroke="currentColor" stroke-width="2.4"
            stroke-linecap="round" stroke-linejoin="round" fill="none"/>
    </svg>
    <div>
      <h1>汇率转换</h1>
    </div>
  </div>
  <div class="top-right">
    <div class="live-pill" id="livePill" data-state="connecting">
      <span class="dot" aria-hidden="true"></span>
      <span id="liveText">连接中</span>
    </div>
    <button class="icon-btn" id="themeBtn" type="button" aria-label="切换主题" title="切换主题">
      <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
        <circle cx="12" cy="12" r="4.2"/>
        <path d="M12 2.6v2M12 19.4v2M2.6 12h2M19.4 12h2M5.4 5.4l1.4 1.4M17.2 17.2l1.4 1.4M18.6 5.4l-1.4 1.4M6.8 17.2l-1.4 1.4"/>
      </svg>
    </button>
  </div>
</header>

<main class="layout">
  <section class="card converter" aria-label="汇率转换">
    <div class="conv-row">
      <div class="conv-main">
        <label class="mini" for="amount">金额</label>
        <input id="amount" class="amount-input" type="text" inputmode="decimal" autocomplete="off"
               spellcheck="false" value="100" aria-label="金额">
      </div>
      <select id="from" class="picker" aria-label="源货币">${opts(from)}</select>
    </div>

    <div class="conv-divider">
      <span class="conv-rate" id="rateLine">1 ${from} = — ${to}</span>
      <button id="swap" class="swap" type="button" title="交换货币" aria-label="交换货币">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M7 4v13M7 17l-3-3M7 17l3-3M17 20V7M17 7l3 3M17 7l-3 3"/>
        </svg>
      </button>
    </div>

    <div class="conv-row">
      <div class="conv-main">
        <span class="mini">结果</span>
        <output id="result" class="amount-output" aria-live="polite">—</output>
      </div>
      <select id="to" class="picker" aria-label="目标货币">${opts(to)}</select>
    </div>

    <footer class="conv-foot">
      <button id="favBtn" class="star" type="button" aria-pressed="false" aria-label="收藏当前货币对" title="收藏当前货币对">
        <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" fill="none" aria-hidden="true">
          <path d="M12 3.6l2.6 5.3 5.9.85-4.25 4.15 1 5.85L12 16.9l-5.25 2.8 1-5.85L3.5 9.75l5.9-.85z"/>
        </svg>
        <span>收藏</span>
      </button>
      <span class="conv-meta muted">
        服务端更新 <b id="updatedAt">${hhmm(snapshot.ts)}</b> · 下次 <b id="nextPoll">—</b>
      </span>
    </footer>
  </section>

  <section class="card board" aria-label="实时行情">
    <header class="card-head">
      <div>
        <h2>实时行情</h2>
        <p class="muted">服务端每 ${Math.round(config.pollMs / 60000)} 分钟抓取，变更即时推送</p>
      </div>
      <span class="pill" id="sourcePill">${esc(snapshot.source)}</span>
    </header>
    <div class="tiles" id="board">${board.map(boardTile).join('')}</div>
  </section>

  <section class="card chart-card" aria-label="历史走势">
    <header class="card-head">
      <div>
        <h2 id="chartTitle">USD/CNY 走势</h2>
        <p class="muted" id="chartSub">加载中…</p>
      </div>
      <div class="tabs" id="ranges" role="tablist" aria-label="时间范围">
        ${config.ranges.map((range) => `<button type="button" role="tab" data-range="${range.key}"
          aria-selected="${range.key === '30D'}">${range.label}</button>`).join('')}
      </div>
    </header>
    <div class="chart-wrap">
      <canvas id="chart" role="img" aria-label="汇率历史走势图"></canvas>
      <div class="chart-empty" id="chartEmpty" hidden></div>
    </div>
    <footer class="chart-foot" id="chartStats"></footer>
  </section>

  <section class="card watch" aria-label="自选货币对">
    <header class="card-head">
      <div>
        <h2>自选</h2>
        <p class="muted">存在服务端，换浏览器/换设备同一份</p>
      </div>
      <span class="pill pill-soft">${watch.length} 组</span>
    </header>
    <ul class="watch-list" id="watchList">
      ${watch.length ? watch.map(watchRow).join('') : '<li class="empty">还没有自选，点转换卡片左下角的星标添加</li>'}
    </ul>
  </section>

  <section class="card alerts" aria-label="汇率提醒">
    <header class="card-head">
      <div>
        <h2>到价提醒</h2>
        <p class="muted">由服务端判定，触发即推送，无需页面轮询</p>
      </div>
      <button class="text-btn" id="alertToggle" type="button">+ 新建</button>
    </header>

    <form class="alert-form" id="alertForm" hidden>
      <div class="alert-grid">
        <select id="alertFrom" aria-label="源货币">${opts(from)}</select>
        <select id="alertTo" aria-label="目标货币">${opts(to)}</select>
        <select id="alertDir" aria-label="触发条件">
          <option value="above">高于等于</option>
          <option value="below">低于等于</option>
        </select>
        <input id="alertValue" class="text-input" type="text" inputmode="decimal" autocomplete="off"
               placeholder="目标汇率" aria-label="目标汇率">
      </div>
      <div class="alert-actions">
        <span class="muted tiny" id="alertHint">1 ${from} = ? ${to}</span>
        <button class="btn-primary" type="submit">创建提醒</button>
      </div>
    </form>

    <ul class="alert-list" id="alertList">
      ${alerts.length ? alerts.map(alertRow).join('') : '<li class="empty">暂无提醒</li>'}
    </ul>
  </section>

  <footer class="statusbar">
    <span>数据源 <b>${esc(snapshot.source)}</b> · 上游基准 <b>${esc(snapshot.asOf ? snapshot.asOf.slice(0, 10) : '—')}</b></span>
    <span>SQLite <b>${(storeStats.bytes / 1024 / 1024).toFixed(2)} MB</b> · 日线 <b>${storeStats.daily}</b> · 盘中点 <b>${storeStats.ticks}</b></span>
    <span>运行 <b>${humanUptime(snapshot.uptime)}</b> · SSE 连接 <b id="clientCount">${snapshot.clients}</b></span>
    <span class="muted">数据仅供参考，不构成交易建议</span>
  </footer>
</main>

<div class="toast-stack" id="toasts" aria-live="polite" aria-atomic="false"></div>
<script id="bootstrap" type="application/json">${bootstrap}</script>
<script src="/assets/app.js" defer></script>
</body>
</html>`;
}

export function renderError(status, message) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${status}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font:15px/1.7 system-ui,sans-serif;background:#0a0f1a;color:#e6edf7;display:grid;place-items:center;height:100vh;margin:0}
main{text-align:center}h1{font-size:44px;margin:0 0 8px;color:#3b82f6}a{color:#7aa2ff}</style></head>
<body><main><h1>${status}</h1><p>${esc(message)}</p><a href="/">返回首页</a></main></body></html>`;
}
