/**
 * SSE 推送链路确定性验证：node scripts/sse-check.mjs
 * 起一个 4 秒轮询的临时实例（独立端口 + 独立数据库），验证：
 *   1) hello 快照  2) 采集后主动推 rates  3) 服务端判定命中后推 alert
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.SSE_TEST_PORT || 8799);
const DATA = path.resolve('.tmp-sse');
const BASE = `http://127.0.0.1:${PORT}`;

fs.rmSync(DATA, { recursive: true, force: true });

const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
  env: { ...process.env, PORT: String(PORT), FX_DATA_DIR: DATA, FX_POLL_MS: '4000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (chunk) => { serverLog += chunk.toString(); });
child.stderr.on('data', (chunk) => { serverLog += chunk.toString(); });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failures = 0;
const expect = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failures += 1;
};

async function waitFor(check, timeoutMs, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch {
      /* 继续等 */
    }
    await sleep(intervalMs);
  }
  return null;
}

let cookie = '';
async function api(pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (cookie) headers.cookie = cookie;
  if (options.body) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + pathname, { ...options, headers });
  for (const raw of res.headers.getSetCookie?.() || []) {
    const pair = raw.split(';')[0];
    if (pair.startsWith('fx_did=')) cookie = pair;
  }
  return res;
}

const controller = new AbortController();
let reader = null;
let buffer = '';
const decoder = new TextDecoder();
const captured = [];

async function readEvent(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const index = buffer.indexOf('\n\n');
    if (index >= 0) {
      const chunk = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const eventMatch = chunk.match(/^event: (.+)$/m);
      const dataMatch = chunk.match(/^data: (.+)$/m);
      if (eventMatch) {
        const payload = dataMatch ? JSON.parse(dataMatch[1]) : null;
        const event = { name: eventMatch[1], payload };
        captured.push(event);
        return event;
      }
      continue;
    }
    if (!reader) return null;
    const { value, done } = await reader.read();
    if (done) return null;
    buffer += decoder.decode(value, { stream: true });
  }
  return null;
}

async function waitForEvent(predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const event = await readEvent(Math.max(500, deadline - Date.now()));
    if (!event) return null;
    if (predicate(event)) return event;
  }
  return null;
}

try {
  const healthy = await waitFor(async () => {
    const res = await fetch(`${BASE}/healthz`);
    if (!res.ok) return false;
    const data = await res.json();
    return data.polls > 0 && data.ok ? data : null;
  }, 60_000, 700);
  expect('临时实例启动并完成首轮采集', Boolean(healthy), healthy ? `source=${healthy.source}` : '超时');

  if (!healthy) throw new Error('实例未就绪');

  // 先拿设备 cookie：提醒按设备隔离，SSE 必须与创建提醒同一身份
  await api('/api/rates');

  const streamRes = await fetch(`${BASE}/api/stream`, {
    headers: { accept: 'text/event-stream', cookie },
    signal: controller.signal,
  });
  expect('SSE 建连', streamRes.status === 200);
  reader = streamRes.body.getReader();

  const hello = await waitForEvent((event) => event.name === 'hello', 5000);
  expect(
    'hello 事件带全量快照',
    Boolean(hello?.payload?.rates && Object.keys(hello.payload.rates).length > 0),
    `币种 ${hello?.payload?.currencyCount}`,
  );

  // 创建必然命中的提醒 → 立即触发（静默），再 rearm 回监控，等下一轮采集推送
  const createRes = await api('/api/alerts', {
    method: 'POST',
    body: JSON.stringify({ base: 'USD', quote: 'CNY', dir: 'above', target: 0.0001 }),
  });
  const created = await createRes.json();
  expect('创建即判定命中', created.triggered === true);

  const rearm = await api(`/api/alerts/${created.alert.id}/rearm`, { method: 'POST' });
  expect('重新挂回监控', rearm.status === 200);

  const ratesEvent = await waitForEvent((event) => event.name === 'rates', 40_000);
  expect(
    '采集后主动推 rates 事件',
    Boolean(ratesEvent?.payload?.rates),
    ratesEvent ? `ts=${new Date(ratesEvent.payload.ts).toISOString()}` : '未收到',
  );

  const alertEvent = await waitForEvent(
    (event) => event.name === 'alert' && event.payload?.id === created.alert.id,
    30_000,
  );
  expect(
    '服务端命中后推 alert 事件',
    Boolean(alertEvent?.payload?.id === created.alert.id),
    alertEvent?.payload ? `rate=${alertEvent.payload.rate} target=${alertEvent.payload.target}` : '未收到',
  );
  expect('事件顺序为先 rates 后 alert', (() => {
    const ratesIndex = captured.findIndex((item) => item.name === 'rates');
    const alertIndex = captured.findIndex((item) => item.name === 'alert' && item.payload?.id === created.alert.id);
    return ratesIndex >= 0 && alertIndex > ratesIndex;
  })(), `events=${captured.map((item) => item.name).join(',')}`);

  controller.abort();
} catch (error) {
  failures += 1;
  console.error('✗ 异常：', error.message);
} finally {
  try {
    controller.abort();
  } catch {
    /* ignore */
  }
  child.kill();
  await sleep(600);
  fs.rmSync(DATA, { recursive: true, force: true });
}

if (failures) {
  console.error(`\nSSE 验证失败（${failures} 项）\n--- 服务端日志 ---\n${serverLog}`);
  process.exit(1);
}
console.log('\nSSE 推送链路验证通过');
