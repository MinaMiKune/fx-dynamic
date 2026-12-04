import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const config = {
  root,
  publicDir: path.join(root, 'public'),
  dataDir: process.env.FX_DATA_DIR || path.join(root, 'data'),
  dbPath: process.env.FX_DB || path.join(process.env.FX_DATA_DIR || path.join(root, 'data'), 'fx.db'),

  host: process.env.HOST || '0.0.0.0',
  port: Number(process.env.PORT || 8787),

  /** 上游刷新间隔：上游本身按天更新，15 分钟足够保持"活着"的观感 */
  pollMs: num(process.env.FX_POLL_MS, 15 * 60 * 1000),
  upstreamTimeout: num(process.env.FX_UPSTREAM_TIMEOUT, 12_000),

  /** 盘中快照保留 3 天，日线保留 400 天 */
  tickKeepMs: 3 * 24 * 3600 * 1000,
  dailyKeepDays: 400,

  /** SSE 心跳 */
  heartbeatMs: 25_000,
  maxClients: 500,

  maxWatch: 12,
  maxAlerts: 20,

  boardPairs: [
    ['USD', 'CNY'],
    ['EUR', 'CNY'],
    ['JPY', 'CNY'],
    ['GBP', 'CNY'],
    ['HKD', 'CNY'],
    ['AUD', 'CNY'],
    ['USD', 'JPY'],
    ['USD', 'HKD'],
  ],

  ranges: [
    { key: '1D', days: 1, label: '1D' },
    { key: '7D', days: 7, label: '7D' },
    { key: '30D', days: 30, label: '30D' },
    { key: '90D', days: 90, label: '90D' },
    { key: '1Y', days: 365, label: '1Y' },
  ],
};

export const version = '1.0.0';
