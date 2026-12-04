import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { crossRate } from './currency.js';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 4000;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS latest (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  ts INTEGER NOT NULL,
  source TEXT NOT NULL,
  as_of TEXT,
  rates TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily (
  day TEXT NOT NULL,
  base TEXT NOT NULL,
  rates TEXT NOT NULL,
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day, base)
);

CREATE TABLE IF NOT EXISTS ticks (
  ts INTEGER NOT NULL,
  base TEXT NOT NULL,
  rates TEXT NOT NULL,
  source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ticks_ts ON ticks (ts);

CREATE TABLE IF NOT EXISTS watchlist (
  device TEXT NOT NULL,
  base TEXT NOT NULL,
  quote TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (device, base, quote)
);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device TEXT NOT NULL,
  base TEXT NOT NULL,
  quote TEXT NOT NULL,
  dir TEXT NOT NULL CHECK (dir IN ('above', 'below')),
  target REAL NOT NULL,
  created_at INTEGER NOT NULL,
  triggered_at INTEGER,
  trigger_rate REAL,
  last_rate REAL
);
CREATE INDEX IF NOT EXISTS idx_alerts_device ON alerts (device, id);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  device TEXT,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events (ts);
`;

export const dayKey = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);

export class Store {
  constructor(file = config.dbPath) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.file = file;
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
    this.q = {
      getLatest: this.db.prepare('SELECT ts, source, as_of, rates FROM latest WHERE id = 1'),
      putLatest: this.db.prepare(`
        INSERT INTO latest (id, ts, source, as_of, rates) VALUES (1, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET ts = excluded.ts, source = excluded.source,
          as_of = excluded.as_of, rates = excluded.rates`),
      putDaily: this.db.prepare(`
        INSERT INTO daily (day, base, rates, source, updated_at) VALUES (?, 'USD', ?, ?, ?)
        ON CONFLICT(day, base) DO UPDATE SET rates = excluded.rates,
          source = excluded.source, updated_at = excluded.updated_at`),
      dailyRange: this.db.prepare(
        'SELECT day, rates FROM daily WHERE base = \'USD\' AND day >= ? ORDER BY day ASC',
      ),
      dailyTail: this.db.prepare(
        'SELECT day, rates FROM daily WHERE base = \'USD\' ORDER BY day DESC LIMIT ?',
      ),
      dailyCount: this.db.prepare('SELECT COUNT(*) AS n FROM daily'),
      putTick: this.db.prepare('INSERT INTO ticks (ts, base, rates, source) VALUES (?, \'USD\', ?, ?)'),
      tickRange: this.db.prepare(
        'SELECT ts, rates FROM ticks WHERE base = \'USD\' AND ts >= ? ORDER BY ts ASC',
      ),
      pruneTicks: this.db.prepare('DELETE FROM ticks WHERE ts < ?'),
      pruneDaily: this.db.prepare('DELETE FROM daily WHERE day < ?'),

      listWatch: this.db.prepare(
        'SELECT base, quote, created_at FROM watchlist WHERE device = ? ORDER BY created_at ASC',
      ),
      addWatch: this.db.prepare(
        'INSERT OR IGNORE INTO watchlist (device, base, quote, created_at) VALUES (?, ?, ?, ?)',
      ),
      delWatch: this.db.prepare('DELETE FROM watchlist WHERE device = ? AND base = ? AND quote = ?'),
      countWatch: this.db.prepare('SELECT COUNT(*) AS n FROM watchlist WHERE device = ?'),

      listAlerts: this.db.prepare(
        'SELECT * FROM alerts WHERE device = ? ORDER BY id DESC LIMIT 30',
      ),
      activeAlerts: this.db.prepare(
        'SELECT * FROM alerts WHERE triggered_at IS NULL ORDER BY id ASC',
      ),
      countAlerts: this.db.prepare('SELECT COUNT(*) AS n FROM alerts WHERE device = ?'),
      addAlert: this.db.prepare(`
        INSERT INTO alerts (device, base, quote, dir, target, created_at) VALUES (?, ?, ?, ?, ?, ?)`),
      delAlert: this.db.prepare('DELETE FROM alerts WHERE id = ? AND device = ?'),
      triggerAlert: this.db.prepare(
        'UPDATE alerts SET triggered_at = ?, trigger_rate = ?, last_rate = ? WHERE id = ?',
      ),
      touchAlert: this.db.prepare('UPDATE alerts SET last_rate = ? WHERE id = ?'),
      rearmAlert: this.db.prepare(
        'UPDATE alerts SET triggered_at = NULL, trigger_rate = NULL WHERE id = ? AND device = ?',
      ),

      logEvent: this.db.prepare(
        'INSERT INTO events (ts, device, kind, payload) VALUES (?, ?, ?, ?)',
      ),
      pruneEvents: this.db.prepare(
        'DELETE FROM events WHERE id < (SELECT MAX(id) - 500 FROM events)',
      ),
      getMeta: this.db.prepare('SELECT v FROM meta WHERE k = ?'),
      putMeta: this.db.prepare(
        'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
      ),
    };
  }

  /* ---------- 最新价 ---------- */

  readLatest() {
    const row = this.q.getLatest.get();
    if (!row) return null;
    try {
      return { ts: row.ts, source: row.source, asOf: row.as_of, rates: JSON.parse(row.rates) };
    } catch {
      return null;
    }
  }

  writeLatest({ ts, source, asOf, rates }) {
    this.q.putLatest.run(ts, source, asOf || null, JSON.stringify(rates));
  }

  /* ---------- 日线 ---------- */

  writeDaily(day, rates, source, ts = Date.now()) {
    this.q.putDaily.run(day, JSON.stringify(rates), source, ts);
  }

  /** [{ day, rate }]，已按货币对换算 */
  dailySeries(base, quote, fromDay) {
    const rows = this.q.dailyRange.all(fromDay);
    const out = [];
    for (const row of rows) {
      let map;
      try {
        map = JSON.parse(row.rates);
      } catch {
        continue;
      }
      const rate = crossRate(map, base, quote);
      if (rate) out.push({ day: row.day, rate });
    }
    return out;
  }

  /** 区间内所有日线的 USD 基准表（正序），一次解析供多处复用 */
  dailyMaps(fromDay) {
    const out = [];
    for (const row of this.q.dailyRange.all(fromDay)) {
      try {
        out.push({ day: row.day, rates: JSON.parse(row.rates) });
      } catch {
        /* 跳过损坏行 */
      }
    }
    return out;
  }

  /** 最近 n 个交易日的 USD 基准表（倒序返回） */
  recentDaily(n = 2) {
    return this.q.dailyTail.all(n).map((row) => {
      try {
        return { day: row.day, rates: JSON.parse(row.rates) };
      } catch {
        return null;
      }
    }).filter(Boolean);
  }

  countDaily() {
    return this.q.dailyCount.get()?.n ?? 0;
  }

  /* ---------- 盘中快照 ---------- */

  writeTick(ts, rates, source) {
    this.q.putTick.run(ts, JSON.stringify(rates), source);
  }

  tickSeries(base, quote, fromTs) {
    const out = [];
    for (const row of this.q.tickRange.all(fromTs)) {
      try {
        const rate = crossRate(JSON.parse(row.rates), base, quote);
        if (rate) out.push({ t: row.ts, rate });
      } catch {
        /* 跳过损坏行 */
      }
    }
    return out;
  }

  prune(now = Date.now()) {
    this.q.pruneTicks.run(now - config.tickKeepMs);
    this.q.pruneDaily.run(dayKey(now - config.dailyKeepDays * 86400_000));
    this.q.pruneEvents.run();
  }

  /* ---------- 自选 ---------- */

  listWatch(device) {
    return this.q.listWatch.all(device);
  }

  addWatch(device, base, quote) {
    this.q.addWatch.run(device, base, quote, Date.now());
  }

  removeWatch(device, base, quote) {
    this.q.delWatch.run(device, base, quote);
  }

  countWatch(device) {
    return this.q.countWatch.get(device)?.n ?? 0;
  }

  /* ---------- 提醒 ---------- */

  listAlerts(device) {
    return this.q.listAlerts.all(device);
  }

  activeAlerts() {
    return this.q.activeAlerts.all();
  }

  countAlerts(device) {
    return this.q.countAlerts.get(device)?.n ?? 0;
  }

  createAlert({ device, base, quote, dir, target }) {
    const info = this.q.addAlert.run(device, base, quote, dir, target, Date.now());
    return Number(info.lastInsertRowid);
  }

  deleteAlert(device, id) {
    return this.q.delAlert.run(id, device).changes > 0;
  }

  markTriggered(id, rate, ts = Date.now()) {
    this.q.triggerAlert.run(ts, rate, rate, id);
  }

  touchAlert(id, rate) {
    this.q.touchAlert.run(rate, id);
  }

  rearmAlert(device, id) {
    return this.q.rearmAlert.run(id, device).changes > 0;
  }

  /* ---------- 事件与统计 ---------- */

  logEvent(device, kind, payload) {
    this.q.logEvent.run(Date.now(), device || null, kind, JSON.stringify(payload));
  }

  meta(key) {
    return this.q.getMeta.get(key)?.v ?? null;
  }

  setMeta(key, value) {
    this.q.putMeta.run(key, String(value));
  }

  stats() {
    let bytes = 0;
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        bytes += fs.statSync(this.file + suffix).size;
      } catch {
        /* 文件可能尚未创建 */
      }
    }
    return {
      path: this.file,
      bytes,
      daily: this.countDaily(),
      ticks: this.db.prepare('SELECT COUNT(*) AS n FROM ticks').get()?.n ?? 0,
      alerts: this.db.prepare('SELECT COUNT(*) AS n FROM alerts').get()?.n ?? 0,
      watch: this.db.prepare('SELECT COUNT(*) AS n FROM watchlist').get()?.n ?? 0,
      events: this.db.prepare('SELECT COUNT(*) AS n FROM events').get()?.n ?? 0,
    };
  }

  close() {
    try {
      this.db.close();
    } catch {
      /* 已关闭 */
    }
  }
}
