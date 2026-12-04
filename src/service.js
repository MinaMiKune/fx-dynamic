import { config, version } from './config.js';
import { crossRate } from './currency.js';
import { dayKey } from './db.js';
import {
  QUARANTINE,
  fetchEcbPair,
  fetchEcbSeries,
  fetchLatestRates,
  isEcbPair,
  stripQuarantined,
} from './provider.js';

const DAY = 86400_000;
const SPARK_DAYS = 32;

export class RateService {
  constructor(store) {
    this.store = store;
    this.clients = new Set();
    this.board = [];
    this.timer = null;
    this.heartbeat = null;
    this.state = {
      rates: null,
      ts: 0,
      asOf: null,
      source: 'init',
      ok: false,
      error: null,
      polls: 0,
      lastAttempt: 0,
      nextPollAt: 0,
      startedAt: Date.now(),
      backfill: 'idle',
    };
  }

  /* ---------------- 生命周期 ---------------- */

  async start() {
    if (QUARANTINE.size) {
      console.log(`[fx] 已下架 ${QUARANTINE.size} 个币种：${[...QUARANTINE.keys()].join(', ')}`);
    }

    const stored = this.store.readLatest();
    if (stored) {
      this.state = { ...this.state, ...stored, rates: stripQuarantined(stored.rates), ok: true };
      this.refreshBoard();
    }

    await this.backfillIfNeeded();
    await this.poll();

    this.timer = setInterval(() => {
      this.poll().catch((error) => console.error('[poll] 未捕获异常', error));
    }, config.pollMs);
    this.timer.unref?.();

    this.heartbeat = setInterval(() => this.ping(), config.heartbeatMs);
    this.heartbeat.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    clearInterval(this.heartbeat);
    for (const client of this.clients) {
      try {
        client.res.end();
      } catch {
        /* 已断开 */
      }
    }
    this.clients.clear();
  }

  /** 首启回填 ECB 一年日线，让走势图开箱即有内容 */
  async backfillIfNeeded() {
    if (this.store.countDaily() >= 5) return;
    this.state.backfill = 'running';
    try {
      const series = await fetchEcbSeries(365);
      const days = Object.keys(series).sort();
      for (const day of days) {
        this.store.writeDaily(day, series[day], 'ecb:backfill', Date.parse(`${day}T00:00:00Z`));
      }
      this.state.backfill = `done:${days.length}`;
      console.log(`[backfill] 回填 ECB 日线 ${days.length} 天`);
    } catch (error) {
      this.state.backfill = `failed:${error.message}`;
      console.warn('[backfill] 回填失败，走势图将随采集逐步积累：', error.message);
    }
  }

  /* ---------------- 采集 ---------------- */

  async poll() {
    this.state.lastAttempt = Date.now();
    try {
      const fresh = await fetchLatestRates();
      const prevRates = this.state.rates;

      // 主源瞬时超时不要用 ECB 的滞后值覆盖：12 小时内已有 160+ 币种数据就沿用上一轮，
      // 否则数字会突然差 0.2% 且涨跌全部归零（ECB 当日值 = 昨日收盘）
      const richRecent = Boolean(
        prevRates
        && Object.keys(prevRates).length > 50
        && this.state.ts
        && Date.now() - this.state.ts < 12 * 3600_000,
      );
      if (fresh.source === 'ecb' && richRecent) {
        this.state.ok = true;
        this.state.error = null;
        this.state.degraded = true;
        this.state.polls += 1;
        this.state.nextPollAt = Date.now() + config.pollMs;
        console.log('[poll] 主源超时，沿用上一次成功数据，未被 ECB 覆盖');
        this.broadcast('rates', {
          ts: this.state.ts,
          asOf: this.state.asOf,
          source: this.state.source,
          currencyCount: Object.keys(prevRates).length,
          rates: prevRates,
          changes: {},
          board: this.board,
          nextPollAt: this.state.nextPollAt,
          triggered: [],
          degraded: true,
        });
        return;
      }

      // 降级到 ECB 时币种会从 160+ 掉到 30，用上一次的全量数据补齐，避免界面"缺币"
      let nextRates = fresh.rates;
      let degraded = false;
      if (prevRates && Object.keys(prevRates).length > Object.keys(fresh.rates).length * 1.5) {
        nextRates = { ...prevRates, ...fresh.rates };
        degraded = true;
      }

      this.state.rates = nextRates;
      this.state.ts = fresh.ts;
      this.state.asOf = fresh.asOf;
      this.state.source = fresh.source;
      this.state.degraded = degraded;
      this.state.ok = true;
      this.state.error = null;
      this.state.polls += 1;

      this.store.writeLatest({ ts: fresh.ts, source: fresh.source, asOf: fresh.asOf, rates: nextRates });
      this.store.writeDaily(dayKey(fresh.ts), nextRates, fresh.source, fresh.ts);
      this.store.writeTick(fresh.ts, nextRates, fresh.source);
      this.store.prune();
      this.refreshBoard();

      const changes = diffRates(prevRates, nextRates);
      const triggered = this.evaluateAlerts();
      this.state.nextPollAt = Date.now() + config.pollMs;

      this.broadcast('rates', {
        ts: fresh.ts,
        asOf: fresh.asOf,
        source: fresh.source,
        currencyCount: Object.keys(nextRates).length,
        rates: nextRates,
        changes,
        board: this.board,
        nextPollAt: this.state.nextPollAt,
        triggered: triggered.map((item) => item.id),
      });

      // 先让前端拿到新价，再发提醒事件，避免通知先于价格到达
      for (const item of triggered) this.broadcastAlert(item);
    } catch (error) {
      this.state.ok = false;
      this.state.error = error.message;
      this.state.nextPollAt = Date.now() + config.pollMs;
      console.error('[poll] 抓取失败：', error.message);
      // 带上 nextPollAt，前端倒计时不会卡在 00:00
      this.broadcast('status', {
        ok: false,
        error: error.message,
        ts: Date.now(),
        nextPollAt: this.state.nextPollAt,
      });
    } finally {
      this.state.nextPollAt = Date.now() + config.pollMs;
    }
  }

  /* ---------------- 行情板 ---------------- */

  refreshBoard() {
    if (!this.state.rates) return [];
    const fromDay = dayKey(Date.now() - SPARK_DAYS * DAY);
    const maps = this.store.dailyMaps(fromDay);

    this.board = config.boardPairs.map(([base, quote]) => {
      const series = [];
      for (const { rates } of maps) {
        const rate = crossRate(rates, base, quote);
        if (rate) series.push(rate);
      }
      const live = crossRate(this.state.rates, base, quote);
      const current = live ?? series[series.length - 1] ?? null;
      const prev = series.length > 1 ? series[series.length - 2] : null;
      const pct = current && prev ? ((current - prev) / prev) * 100 : null;
      return {
        base,
        quote,
        rate: current,
        prev,
        pct,
        spark: series.slice(-24),
      };
    });
    return this.board;
  }

  /* ---------------- 提醒 ---------------- */

  evaluateAlerts() {
    if (!this.state.rates) return [];
    const hits = [];
    for (const alert of this.store.activeAlerts()) {
      const result = this.checkAlert(alert, { silent: true });
      if (result.hit) hits.push({ ...alert, rate: result.rate });
    }
    if (hits.length) console.log(`[alert] 触发 ${hits.length} 条提醒`);
    return hits;
  }

  /** 单条判定：命中则落库并记事件；silent 为 true 时不推送（由调用方决定时机） */
  checkAlert(alert, { silent = false } = {}) {
    if (!this.state.rates) return { hit: false, rate: null };
    const rate = crossRate(this.state.rates, alert.base, alert.quote);
    if (!rate) return { hit: false, rate: null };
    const hit = alert.dir === 'above' ? rate >= alert.target : rate <= alert.target;
    if (!hit) {
      this.store.touchAlert(alert.id, rate);
      return { hit: false, rate };
    }

    this.store.markTriggered(alert.id, rate);
    this.store.logEvent(alert.device, 'alert', {
      id: alert.id,
      pair: `${alert.base}/${alert.quote}`,
      dir: alert.dir,
      target: alert.target,
      rate,
    });
    if (!silent) this.broadcastAlert({ ...alert, rate });
    return { hit: true, rate };
  }

  broadcastAlert(alert) {
    this.broadcast(
      'alert',
      {
        id: alert.id,
        base: alert.base,
        quote: alert.quote,
        dir: alert.dir,
        target: alert.target,
        rate: alert.rate,
        ts: Date.now(),
      },
      alert.device,
    );
  }

  /* ---------------- 历史 ---------------- */

  async history(base, quote, rangeKey = '30D') {
    const range = config.ranges.find((item) => item.key === rangeKey) || config.ranges[2];

    if (range.key === '1D') {
      const points = this.store
        .tickSeries(base, quote, Date.now() - 30 * 3600_000)
        .map((point) => ({ t: point.t, rate: point.rate }));
      return this.withStats({
        base,
        quote,
        range: range.key,
        source: 'live',
        points,
        note: points.length < 2 ? '盘中快照每 15 分钟记录一次，攒够 2 个点后自动出图' : null,
      });
    }

    const fromDay = dayKey(Date.now() - range.days * DAY);
    let points = this.store
      .dailySeries(base, quote, fromDay)
      .map((point) => ({ t: Date.parse(`${point.day}T00:00:00Z`), rate: point.rate }));
    let source = 'store';
    let note = null;

    if (points.length < 3) {
      if (isEcbPair(base, quote)) {
        try {
          points = (await fetchEcbPair(base, quote, range.days)).map((point) => ({
            t: Date.parse(`${point.day}T00:00:00Z`),
            rate: point.rate,
          }));
          source = 'ecb';
        } catch (error) {
          note = `ECB 历史获取失败：${error.message}`;
        }
      } else {
        note = `${base}/${quote} 不在 ECB 免费历史范围内，需由本站采集逐步积累`;
      }
    }

    // 末尾补上当前实时点，曲线更贴近"现在"
    const live = this.state.rates ? crossRate(this.state.rates, base, quote) : null;
    if (live && points.length) {
      const last = points[points.length - 1];
      if (Date.now() - last.t > 6 * 3600_000) points.push({ t: Date.now(), rate: live });
      else points[points.length - 1] = { t: Math.max(last.t, Date.now()), rate: live };
    }

    return this.withStats({ base, quote, range: range.key, source, points, note });
  }

  withStats(payload) {
    const { points } = payload;
    if (!points.length) {
      return { ...payload, stats: null };
    }
    const rates = points.map((point) => point.rate);
    const first = rates[0];
    const last = rates[rates.length - 1];
    return {
      ...payload,
      stats: {
        first,
        last,
        change: last - first,
        pct: first ? ((last - first) / first) * 100 : null,
        low: Math.min(...rates),
        high: Math.max(...rates),
        points: points.length,
        from: points[0].t,
        to: points[points.length - 1].t,
      },
    };
  }

  /* ---------------- SSE ---------------- */

  snapshot() {
    return {
      ok: this.state.ok,
      ts: this.state.ts,
      asOf: this.state.asOf,
      source: this.state.source,
      error: this.state.error,
      polls: this.state.polls,
      nextPollAt: this.state.nextPollAt,
      currencyCount: this.state.rates ? Object.keys(this.state.rates).length : 0,
      rates: this.state.rates || {},
      board: this.board,
      serverTime: Date.now(),
      uptime: Date.now() - this.state.startedAt,
      clients: this.clients.size,
      version,
    };
  }

  subscribe(req, res, device) {
    if (this.clients.size >= config.maxClients) {
      res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '连接数已满，请稍后重试' }));
      return;
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 4000\n\n');

    const client = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, res, device, since: Date.now() };
    this.clients.add(client);

    this.send(res, 'hello', this.snapshot());

    const cleanup = () => {
      this.clients.delete(client);
    };
    req.on('close', cleanup);
    req.on('aborted', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  send(res, event, data) {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      /* 连接已断开 */
    }
  }

  broadcast(event, data, device = null) {
    if (!this.clients.size) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of [...this.clients]) {
      if (device && client.device !== device) continue;
      try {
        client.res.write(frame);
      } catch {
        this.clients.delete(client);
        try {
          client.res.end();
        } catch {
          /* ignore */
        }
      }
    }
  }

  ping() {
    for (const client of [...this.clients]) {
      try {
        client.res.write(`: ping ${Date.now()}\n\n`);
      } catch {
        this.clients.delete(client);
        try {
          client.res.end();
        } catch {
          /* 已断开 */
        }
      }
    }
  }
}

function diffRates(prev, next) {
  if (!prev) return {};
  const changes = {};
  for (const [code, rate] of Object.entries(next)) {
    const before = prev[code];
    if (!before || !Number.isFinite(before)) continue;
    if (Math.abs(rate - before) > before * 1e-9) {
      changes[code] = { prev: before, next: rate, pct: ((rate - before) / before) * 100 };
    }
  }
  return changes;
}
