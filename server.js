import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { config, version } from './src/config.js';
import { crossRate, isCurrencyCode } from './src/currency.js';
import { Store } from './src/db.js';
import { stripQuarantined } from './src/provider.js';
import { RateService } from './src/service.js';
import { renderError, renderPage } from './src/views.js';

let store;
try {
  store = new Store();
} catch (error) {
  console.error(`[fx] 数据库无法打开：${error.message}`);
  console.error(`[fx] 路径 ${config.dbPath}；Docker 部署请确认宿主数据目录属主为 10001:10001`);
  process.exit(1);
}
const service = new RateService(store);
const startedAt = Date.now();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/* ---------------- 基础工具 ---------------- */

/** 统一响应头：禁嗅探 + 同源 referrer，页面与接口都带 */
const BASE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
};

const json = (res, status, payload) => {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...BASE_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
};

const html = (res, status, body) => {
  res.writeHead(status, {
    ...BASE_HEADERS,
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-cache',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
};

/** 带 HTTP 状态码的输入错误：由最外层统一转成 4xx，而不是 500 */
const inputError = (message, status) => Object.assign(new Error(message), { status });

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        chunks.length = 0;
        // 丢弃剩余数据而不是 destroy：让客户端能收到 413 而不是连接被重置
        req.resume();
        reject(inputError('请求体过大', 413));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(inputError('请求体不是合法 JSON', 400));
      }
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    const raw = part.slice(index + 1).trim();
    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      // 畸形百分号编码：保留原文，不能让整站因一个坏 cookie 变 500
      out[key] = raw;
    }
  }
  return out;
}

const DEVICE_RE = /^[a-zA-Z0-9-]{8,64}$/;

function resolveDevice(req, res) {
  const cookies = parseCookies(req.headers.cookie || '');
  let device = cookies.fx_did;
  if (!device || !DEVICE_RE.test(device)) {
    device = crypto.randomUUID();
    req.fxNewDevice = true;
    // 反代转发 https 时补 Secure，避免 token 在明文连接里回传
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const secure = proto === 'https' ? '; Secure' : '';
    res.setHeader(
      'set-cookie',
      `fx_did=${device}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly${secure}`,
    );
  }
  return device;
}

/** 真实客户端 IP：取 X-Forwarded-For 最后一段（本机 nginx 追加的那一段） */
function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '');
  const last = xff.split(',').pop().trim();
  return last || req.socket.remoteAddress || 'unknown';
}

/** 写请求限流：每设备每分钟 30 次 */
const writeBuckets = new Map();
function hitBucket(key, limit = 30) {
  const now = Date.now();
  const bucket = writeBuckets.get(key) || { reset: now + 60_000, count: 0 };
  if (now > bucket.reset) {
    bucket.reset = now + 60_000;
    bucket.count = 0;
  }
  bucket.count += 1;
  writeBuckets.set(key, bucket);
  if (writeBuckets.size > 5000) writeBuckets.clear();
  return bucket.count <= limit;
}

/**
 * 新设备（没有 fx_did）的写请求同时按来源 IP 计数：
 * 否则脚本只要不带 cookie 就能每次换一个设备身份，绕过限流无限建数据。
 */
function allowWrite(req, device) {
  const okDevice = hitBucket(`d:${device}`);
  if (!req.fxNewDevice) return okDevice;
  return hitBucket(`ip:${clientIp(req)}`) && okDevice;
}

function serveStatic(req, res, pathname) {
  const rel = pathname.replace(/^\/+/, '');
  const target = path.resolve(config.publicDir, rel);
  if (!target.startsWith(config.publicDir + path.sep)) {
    html(res, 403, renderError(403, '禁止访问'));
    return true;
  }
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag });
    res.end();
    return true;
  }
  res.writeHead(200, {
    ...BASE_HEADERS,
    'content-type': MIME[path.extname(target)] || 'application/octet-stream',
    'cache-control': 'public, max-age=300',
    etag,
    'content-length': stat.size,
  });
  fs.createReadStream(target).pipe(res);
  return true;
}

/* ---------------- 视图数据 ---------------- */

function decorate(pairs, rates, recent) {
  const prevRates = recent[1]?.rates || null;
  return pairs.map(({ base, quote }) => {
    const rate = rates ? crossRate(rates, base, quote) : null;
    const prev = prevRates ? crossRate(prevRates, base, quote) : null;
    const pct = rate && prev ? ((rate - prev) / prev) * 100 : null;
    return { base, quote, rate, prev, pct };
  });
}

function pageData(device) {
  const snapshot = service.snapshot();
  const recent = store.recentDaily(2);
  const watch = decorate(store.listWatch(device), snapshot.rates, recent);
  const alerts = store.listAlerts(device).map((alert) => ({
    ...alert,
    last_rate: alert.last_rate ?? (snapshot.rates ? crossRate(snapshot.rates, alert.base, alert.quote) : null),
  }));
  return {
    snapshot,
    board: service.board.length ? service.board : decorate(config.boardPairs.map(([base, quote]) => ({ base, quote })), snapshot.rates, recent),
    watch,
    alerts,
    storeStats: store.stats(),
    device,
  };
}

/* ---------------- 路由 ---------------- */

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname, searchParams } = url;
  const method = req.method || 'GET';

  if (pathname === '/healthz') {
    json(res, 200, {
      ok: service.state.ok,
      uptime: Date.now() - startedAt,
      source: service.state.source,
      polls: service.state.polls,
      clients: service.clients.size,
      db: store.stats(),
      version,
    });
    return;
  }

  if (pathname === '/api/stream' && method === 'GET') {
    const device = resolveDevice(req, res);
    service.subscribe(req, res, device);
    return;
  }

  // 页面用内联 data-uri 图标，浏览器仍会请求 /favicon.ico：直接 204，别写进日志
  if (pathname === '/favicon.ico') {
    res.writeHead(204, { 'cache-control': 'public, max-age=86400' });
    res.end();
    return;
  }

  if (pathname.startsWith('/api/')) {
    const device = resolveDevice(req, res);

    if (pathname === '/api/rates' && method === 'GET') {
      const snapshot = service.snapshot();
      json(res, 200, {
        ok: snapshot.ok,
        ts: snapshot.ts,
        asOf: snapshot.asOf,
        source: snapshot.source,
        count: snapshot.currencyCount,
        rates: snapshot.rates,
        board: snapshot.board,
        nextPollAt: snapshot.nextPollAt,
      });
      return;
    }

    if (pathname === '/api/history' && method === 'GET') {
      const base = String(searchParams.get('base') || 'USD').toUpperCase();
      const quote = String(searchParams.get('quote') || 'CNY').toUpperCase();
      const range = String(searchParams.get('range') || '30D').toUpperCase();
      if (!isCurrencyCode(base) || !isCurrencyCode(quote)) {
        json(res, 400, { error: '货币代码不合法' });
        return;
      }
      json(res, 200, await service.history(base, quote, range));
      return;
    }

    if (pathname === '/api/watch' && method === 'GET') {
      const snapshot = service.snapshot();
      const items = decorate(store.listWatch(device), snapshot.rates, store.recentDaily(2));
      json(res, 200, { items });
      return;
    }

    if (pathname === '/api/watch' && method === 'POST') {
      if (!allowWrite(req, device)) {
        json(res, 429, { error: '操作过于频繁，请稍后再试' });
        return;
      }
      const body = await readBody(req);
      const base = String(body.base || '').toUpperCase();
      const quote = String(body.quote || '').toUpperCase();
      if (!isCurrencyCode(base) || !isCurrencyCode(quote) || base === quote) {
        json(res, 400, { error: '货币对不合法' });
        return;
      }
      if (store.countWatch(device) >= config.maxWatch) {
        json(res, 400, { error: `自选最多 ${config.maxWatch} 组` });
        return;
      }
      store.addWatch(device, base, quote);
      const snapshot = service.snapshot();
      const [item] = decorate([{ base, quote }], snapshot.rates, store.recentDaily(2));
      json(res, 200, { item, items: decorate(store.listWatch(device), snapshot.rates, store.recentDaily(2)) });
      return;
    }

    if (pathname === '/api/watch' && method === 'DELETE') {
      if (!allowWrite(req, device)) {
        json(res, 429, { error: '操作过于频繁，请稍后再试' });
        return;
      }
      const body = await readBody(req);
      const base = String(body.base || searchParams.get('base') || '').toUpperCase();
      const quote = String(body.quote || searchParams.get('quote') || '').toUpperCase();
      if (!isCurrencyCode(base) || !isCurrencyCode(quote)) {
        json(res, 400, { error: '货币对不合法' });
        return;
      }
      store.removeWatch(device, base, quote);
      json(res, 200, { ok: true, items: decorate(store.listWatch(device), service.state.rates, store.recentDaily(2)) });
      return;
    }

    if (pathname === '/api/alerts' && method === 'GET') {
      const snapshot = service.snapshot();
      const items = store.listAlerts(device).map((alert) => ({
        ...alert,
        last_rate: alert.last_rate ?? (snapshot.rates ? crossRate(snapshot.rates, alert.base, alert.quote) : null),
      }));
      json(res, 200, { items });
      return;
    }

    if (pathname === '/api/alerts' && method === 'POST') {
      if (!allowWrite(req, device)) {
        json(res, 429, { error: '操作过于频繁，请稍后再试' });
        return;
      }
      const body = await readBody(req);
      const base = String(body.base || '').toUpperCase();
      const quote = String(body.quote || '').toUpperCase();
      const dir = body.dir === 'below' ? 'below' : 'above';
      const target = Number(body.target);
      if (!isCurrencyCode(base) || !isCurrencyCode(quote) || base === quote) {
        json(res, 400, { error: '货币对不合法' });
        return;
      }
      if (!Number.isFinite(target) || target <= 0) {
        json(res, 400, { error: '目标汇率需为正数' });
        return;
      }
      if (store.countAlerts(device) >= config.maxAlerts) {
        json(res, 400, { error: `提醒最多 ${config.maxAlerts} 条` });
        return;
      }
      const id = store.createAlert({ device, base, quote, dir, target });
      const created = store.listAlerts(device).find((item) => item.id === id);
      // 创建即判定一次：条件本来就满足的，立刻给出结果，不必等到下轮采集
      const evaluated = created ? service.checkAlert(created, { silent: true }) : { hit: false };
      const triggered = evaluated.hit;
      const alert = store.listAlerts(device).find((item) => item.id === id);
      json(res, 200, {
        alert,
        triggered,
        rate: service.state.rates ? crossRate(service.state.rates, base, quote) : null,
      });
      return;
    }

    const alertAction = pathname.match(/^\/api\/alerts\/(\d+)(?:\/(rearm))?$/);
    if (alertAction) {
      const id = Number(alertAction[1]);
      if (alertAction[2] === 'rearm' && method === 'POST') {
        if (!allowWrite(req, device)) {
          json(res, 429, { error: '操作过于频繁，请稍后再试' });
          return;
        }
        const ok = store.rearmAlert(device, id);
        json(res, ok ? 200 : 404, ok ? { ok: true } : { error: '提醒不存在' });
        return;
      }
      if (method === 'DELETE') {
        if (!allowWrite(req, device)) {
          json(res, 429, { error: '操作过于频繁，请稍后再试' });
          return;
        }
        const ok = store.deleteAlert(device, id);
        json(res, ok ? 200 : 404, ok ? { ok: true } : { error: '提醒不存在' });
        return;
      }
    }

    json(res, 404, { error: '接口不存在' });
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') {
    html(res, 405, renderError(405, '方法不允许'));
    return;
  }

  if (pathname === '/' || pathname === '/index.html') {
    const device = resolveDevice(req, res);
    html(res, 200, renderPage(pageData(device)));
    return;
  }

  if (pathname.startsWith('/assets/') && serveStatic(req, res, pathname)) return;

  html(res, 404, renderError(404, '页面不存在'));
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    if (status >= 500) console.error('[http] 处理失败', req.method, req.url, error);
    if (!res.headersSent) {
      json(res, status, { error: status >= 500 ? '服务内部错误' : error.message });
    } else {
      res.end();
    }
  });
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;

const cached = store.readLatest();
if (cached) {
  Object.assign(service.state, cached, { rates: stripQuarantined(cached.rates), ok: true });
  service.refreshBoard();
}

server.listen(config.port, config.host, () => {
  console.log(`[fx] 动态汇率服务已启动 → http://${config.host}:${config.port}`);
  console.log(`[fx] 数据库 ${config.dbPath}`);
  service.start().catch((error) => console.error('[fx] 服务初始化失败', error));
});

const shutdown = (signal) => {
  console.log(`[fx] 收到 ${signal}，正在关闭…`);
  service.stop();
  server.close(() => {
    store.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 4000).unref();
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
