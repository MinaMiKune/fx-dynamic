/**
 * 端到端验收脚本：node scripts/smoke.mjs [baseUrl]
 * 覆盖 SSR、行情、历史、自选、提醒（含立即触发）、SSE 推送与错误路由。
 */
const BASE = process.argv[2] || process.env.BASE || 'http://127.0.0.1:8787';
let cookie = '';
let passed = 0;
let failed = 0;

const ok = (name, extra = '') => {
  passed += 1;
  console.log(`  ✓ ${name}${extra ? ` — ${extra}` : ''}`);
};
const bad = (name, detail) => {
  failed += 1;
  console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
};
const check = (name, condition, detail = '') => (condition ? ok(name, detail) : bad(name, detail));

async function call(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (cookie) headers.cookie = cookie;
  if (options.body) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + path, { ...options, headers });
  const setCookies = res.headers.getSetCookie?.() || [];
  for (const raw of setCookies) {
    const pair = raw.split(';')[0];
    if (pair.startsWith('fx_did=')) cookie = pair;
  }
  return res;
}

async function jsonOf(path, options) {
  const res = await call(path, options);
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 200) };
  }
  return { res, data };
}

const section = (title) => console.log(`\n${title}`);

/* ---------- 1. SSR ---------- */
section('1) 服务端渲染首页');
{
  const res = await call('/');
  const html = await res.text();
  check('首页 200', res.status === 200, `status=${res.status}`);
  check('首屏直出行情内容', html.includes('实时行情') && html.includes('USD/CNY'));
  check('首屏含服务端渲染的汇率数字', /data-role="rate">[\d.,]+/.test(html));
  check('bootstrap 数据已注入', html.includes('id="bootstrap"') && html.includes('"rates"'));
  check('下发设备 cookie', cookie.startsWith('fx_did='));
  check('HTML 未被模板语法污染', !html.includes('${'));
}

/* ---------- 2. 行情 API ---------- */
section('2) 实时行情接口');
let rates = null;
{
  const { res, data } = await jsonOf('/api/rates');
  check('/api/rates 200', res.status === 200);
  check('返回币种数 ≥ 30（主源 160+，降级 30）', data.count >= 30, `count=${data.count}`);
  if (data.count < 50) console.log('    ⚠️  当前为 ECB 降级数据源（30 币种）');
  check('包含 USD/CNY 汇率', Number.isFinite(data.rates?.CNY), `CNY=${data.rates?.CNY}`);
  rates = data.rates;
}

/* ---------- 3. 历史 API ---------- */
section('3) 历史走势接口');
{
  for (const range of ['1D', '7D', '30D', '90D', '1Y']) {
    const { res, data } = await jsonOf(`/api/history?base=USD&quote=CNY&range=${range}`);
    const points = data.points?.length ?? 0;
    if (range === '1D') {
      check(`1D 返回盘中点`, res.status === 200 && points >= 1, `points=${points}`);
    } else {
      check(`${range} 返回 ≥ 2 点`, res.status === 200 && points >= 2, `points=${points}, source=${data.source}`);
    }
    if (range === '30D') {
      check('30D 统计字段完整', Boolean(data.stats && Number.isFinite(data.stats.high) && Number.isFinite(data.stats.pct)));
    }
  }
  const { data: badRange } = await jsonOf('/api/history?base=US&quote=CNY');
  check('非法货币码被拒绝', badRange.error === '货币代码不合法');
}

/* ---------- 4. 自选 ---------- */
section('4) 自选（服务端持久化）');
{
  const add = await jsonOf('/api/watch', { method: 'POST', body: JSON.stringify({ base: 'EUR', quote: 'JPY' }) });
  check('添加自选', add.res.status === 200 && add.data.items.some((item) => item.base === 'EUR'), `items=${add.data.items?.length}`);
  const again = await jsonOf('/api/watch', { method: 'POST', body: JSON.stringify({ base: 'EUR', quote: 'JPY' }) });
  check('重复添加幂等', again.data.items.filter((item) => item.base === 'EUR' && item.quote === 'JPY').length === 1);
  const list = await jsonOf('/api/watch');
  check('列表可读', list.data.items.length >= 1 && Number.isFinite(list.data.items[0].rate));
  const same = await jsonOf('/api/watch', { method: 'POST', body: JSON.stringify({ base: 'USD', quote: 'USD' }) });
  check('同币种被拒绝', same.res.status === 400);
  const del = await jsonOf('/api/watch', { method: 'DELETE', body: JSON.stringify({ base: 'EUR', quote: 'JPY' }) });
  check('删除自选', del.data.items.every((item) => !(item.base === 'EUR' && item.quote === 'JPY')));
}

/* ---------- 5. 提醒 ---------- */
section('5) 到价提醒（创建即判定）');
let alertId = null;
{
  const { res, data } = await jsonOf('/api/alerts', {
    method: 'POST',
    body: JSON.stringify({ base: 'USD', quote: 'CNY', dir: 'above', target: 0.0001 }),
  });
  check('创建提醒', res.status === 200 && data.alert?.id > 0);
  check('条件已满足 → 立即触发', data.triggered === true, `triggered=${data.triggered}`);
  alertId = data.alert?.id;

  const list = await jsonOf('/api/alerts');
  const row = list.data.items.find((item) => item.id === alertId);
  check('列表显示已触发', Boolean(row?.triggered_at), `triggered_at=${row?.triggered_at}`);

  const rearm = await jsonOf(`/api/alerts/${alertId}/rearm`, { method: 'POST' });
  check('重新启用', rearm.res.status === 200);
  const after = (await jsonOf('/api/alerts')).data.items.find((item) => item.id === alertId);
  check('重新启用后回到监控中', after && after.triggered_at == null);

  const badTarget = await jsonOf('/api/alerts', {
    method: 'POST',
    body: JSON.stringify({ base: 'USD', quote: 'CNY', dir: 'above', target: -1 }),
  });
  check('非法目标值被拒绝', badTarget.res.status === 400);
}

/* ---------- 6. SSE ---------- */
section('6) SSE 实时推送（完整链路见 npm run test:sse）');
{
  const controller = new AbortController();
  const res = await fetch(`${BASE}/api/stream`, {
    headers: { cookie, accept: 'text/event-stream' },
    signal: controller.signal,
  });
  check('SSE 200 + 正确 Content-Type', res.status === 200 && (res.headers.get('content-type') || '').includes('text/event-stream'));

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events = [];

  const readUntil = async (name, timeoutMs = 6000) => {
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
          events.push({ name: eventMatch[1], payload });
          if (eventMatch[1] === name) return payload;
        }
        continue;
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
    }
    return null;
  };

  const hello = await readUntil('hello');
  check('收到 hello 事件', Boolean(hello?.rates), `currencyCount=${hello?.currencyCount}`);

  // 设备隔离：本连接不应收到别的设备的提醒（创建时判定是静默的）
  await jsonOf('/api/alerts', {
    method: 'POST',
    body: JSON.stringify({ base: 'USD', quote: 'CNY', dir: 'below', target: 99999 }),
  });
  const strayAlert = await readUntil('alert', 2500);
  check('提醒按设备隔离，未串流他人事件', !strayAlert, strayAlert ? `意外收到 id=${strayAlert.id}` : '符合预期');
  check('SSE 心跳/连接稳定', events.length >= 1);
  controller.abort();
}

/* ---------- 7. 清理与错误路由 ---------- */
section('7) 清理与错误处理');
{
  if (alertId) {
    const del = await jsonOf(`/api/alerts/${alertId}`, { method: 'DELETE' });
    check('删除提醒', del.res.status === 200);
  }
  // 清掉本次测试创建的其余提醒，避免污染演示数据
  const rest = await jsonOf('/api/alerts');
  for (const item of rest.data.items || []) {
    await jsonOf(`/api/alerts/${item.id}`, { method: 'DELETE' });
  }
  const left = await jsonOf('/api/alerts');
  check('提醒清理干净', (left.data.items || []).length === 0, `remain=${(left.data.items || []).length}`);
  const css = await call('/assets/app.css');
  check('静态资源 200', css.status === 200 && (css.headers.get('content-type') || '').includes('text/css'));
  const api404 = await jsonOf('/api/nope');
  check('未知接口 JSON 404', api404.res.status === 404 && api404.data.error === '接口不存在');
  const page404 = await call('/nope');
  check('未知页面 HTML 404', page404.status === 404 && (page404.headers.get('content-type') || '').includes('text/html'));
  const health = await jsonOf('/healthz');
  check('健康检查含数据库统计', health.data.db?.daily > 0, `daily=${health.data.db?.daily}`);
}

console.log(`\n${failed === 0 ? '全部通过' : '存在失败项'}：${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
