import { config } from './config.js';

const ER_API = 'https://open.er-api.com/v6/latest/USD';
const FRANKFURTER = 'https://api.frankfurter.dev/v1';

/** 带超时与一次重试的 JSON 请求 */
async function getJson(url, { timeout = config.upstreamTimeout, retry = 1 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retry; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: {
          accept: 'application/json',
          'user-agent': 'fx-dynamic/1.0 (+https://github.com/)',
        },
        signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} @ ${url}`);
      return await response.json();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/**
 * 下架清单：上游数据不可信或已废止的代码，在所有来源统一过滤。
 * 新增一条即可，键为货币代码，值为下架原因（启动日志会打印）。
 */
export const QUARANTINE = new Map([
  ['ZWG', '上游返回占位值 2.0（实际约 26.7），与独立源偏差 92%'],
  ['ZWL', '同为占位值 2.0，且 2024 年已被 ZWG 取代'],
  ['SDG', '苏丹镑官方/平行双轨，与独立源长期偏离约 15%'],
]);

/** 过滤下架币种（用于缓存数据，保证首屏不会短暂出现已下架代码） */
export function stripQuarantined(rates) {
  if (!rates) return rates;
  const clean = {};
  for (const [code, value] of Object.entries(rates)) {
    if (!QUARANTINE.has(code)) clean[code] = value;
  }
  return clean;
}

function normalize(rates) {
  const clean = { USD: 1 };
  for (const [code, value] of Object.entries(rates || {})) {
    if (!/^[A-Z]{3}$/.test(code)) continue;
    if (QUARANTINE.has(code)) continue;
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) clean[code] = n;
  }
  return clean;
}

/**
 * 抓取最新汇率（USD 基准）。
 * 主源 open.er-api.com（160+ 币种，日更），失败降级 ECB/Frankfurter（30 币种）。
 */
export async function fetchLatestRates() {
  const errors = [];

  try {
    const data = await getJson(ER_API, { retry: 2, timeout: 10_000 });
    if (data?.result !== 'success' || !data.rates) throw new Error('er-api 返回结构异常');
    const rates = normalize(data.rates);
    if (Object.keys(rates).length < 10) throw new Error('er-api 币种数量异常');
    return {
      rates,
      source: 'er-api',
      asOf: data.time_last_update_utc
        ? new Date(data.time_last_update_utc).toISOString()
        : new Date().toISOString(),
      ts: Date.now(),
      currencyCount: Object.keys(rates).length,
    };
  } catch (error) {
    errors.push(`er-api: ${error.message}`);
  }

  try {
    const data = await getJson(`${FRANKFURTER}/latest?base=USD`);
    const rates = normalize(data?.rates);
    if (Object.keys(rates).length < 5) throw new Error('frankfurter 币种数量异常');
    return {
      rates,
      source: 'ecb',
      asOf: `${data.date}T00:00:00.000Z`,
      ts: Date.now(),
      currencyCount: Object.keys(rates).length,
    };
  } catch (error) {
    errors.push(`frankfurter: ${error.message}`);
  }

  throw new Error(`上游全部失败 → ${errors.join(' | ')}`);
}

const DAY = 86400_000;
const isoDay = (ts) => new Date(ts).toISOString().slice(0, 10);

/**
 * ECB 历史（仅 30 种主要货币），用于首启回填与自有库不足时兜底。
 * 返回 { 'YYYY-MM-DD': {CODE: rate, ...} }
 */
export async function fetchEcbSeries(days = 365) {
  const end = Date.now();
  const start = end - days * DAY;
  const url = `${FRANKFURTER}/${isoDay(start)}..${isoDay(end)}?base=USD`;
  const data = await getJson(url, { timeout: 20_000 });
  const out = {};
  for (const [day, rates] of Object.entries(data?.rates || {})) {
    const map = normalize(rates);
    if (Object.keys(map).length > 2) out[day] = map;
  }
  return out;
}

/** 单货币对历史（ECB 口径），返回 [{ day, rate }] */
export async function fetchEcbPair(base, quote, days = 365) {
  const end = Date.now();
  const start = end - days * DAY;
  const url = `${FRANKFURTER}/${isoDay(start)}..${isoDay(end)}?base=${base}&symbols=${quote}`;
  const data = await getJson(url, { timeout: 20_000 });
  const out = [];
  for (const [day, rates] of Object.entries(data?.rates || {})) {
    const rate = Number(rates?.[quote]);
    if (Number.isFinite(rate) && rate > 0) out.push({ day, rate });
  }
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

/** 判断某货币对是否在 ECB 覆盖范围内（ECB 不含 USD 作为被报价币时也能算，故只需两边均为 ECB 币种） */
export const ECB_CURRENCIES = new Set([
  'USD', 'EUR', 'JPY', 'BGN', 'CZK', 'DKK', 'GBP', 'HUF', 'PLN', 'RON', 'SEK', 'CHF',
  'ISK', 'NOK', 'TRY', 'AUD', 'BRL', 'CAD', 'CNY', 'HKD', 'IDR', 'ILS', 'INR', 'KRW',
  'MXN', 'MYR', 'NZD', 'PHP', 'SGD', 'THB', 'ZAR',
]);

export const isEcbPair = (base, quote) => ECB_CURRENCIES.has(base) && ECB_CURRENCIES.has(quote);
