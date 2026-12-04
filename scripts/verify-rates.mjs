/**
 * 汇率抽查：node scripts/verify-rates.mjs [服务地址]
 * 用三个独立源交叉核对本站数据：ECB(Frankfurter)、fawazahmed0、floatrates。
 * 规则：两个独立源彼此相差 <0.5% 视为“共识”，若本站与共识偏差 >5% 则判为异常并退出码 1。
 */
import { QUARANTINE } from '../src/provider.js';

const BASE = process.argv[2] || process.env.BASE || 'http://127.0.0.1:8787';

// 已确认并接受的口径差异：只提示，不算失败
const ACCEPTED = new Map([
  ['IRR', '伊朗里亚尔官方价 vs 市场价长期双轨，本站保留官方口径'],
]);

const ISO = `AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD
CAD CDF CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD
HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD
MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG
QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS
UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XOF XPF YER ZAR ZMW ZWG`.split(/\s+/);

const FUNDS = 'XAU XAG XDR XPT XPD XBA XBB XBC XBD XSU XUA XTS XXX BOV CHE CHW COU MXV USN UYI UYW CLF'.split(/\s+/);

const MAJORS = ['CNY', 'EUR', 'JPY', 'GBP', 'HKD', 'KRW', 'SGD', 'AUD', 'CAD', 'CHF', 'TWD', 'THB',
  'INR', 'AED', 'MXN', 'BRL', 'ZAR', 'RUB', 'TRY', 'VND'];

async function getJson(url, timeout = 20_000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const our = await getJson(`${BASE}/api/rates`);
if (!our.rates) {
  console.error('本站接口没有返回 rates，先确认服务在跑：', BASE);
  process.exit(2);
}
const codes = Object.keys(our.rates).sort();
const rates = our.rates;

const refs = {};
for (const [name, url, pick] of [
  ['ecb', 'https://api.frankfurter.dev/v1/latest?base=USD', (d) => d.rates],
  ['fawaz', 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json',
    (d) => Object.fromEntries(Object.entries(d.usd || {}).map(([k, v]) => [k.toUpperCase(), v]))],
  ['float', 'https://www.floatrates.com/daily/usd.json',
    (d) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k.toUpperCase(), Number(v?.rate)]))],
]) {
  try {
    refs[name] = pick(await getJson(url));
  } catch (error) {
    console.warn(`⚠️  参考源 ${name} 不可用：${error.message}`);
    refs[name] = null;
  }
}

const pct = (mine, ref) => (Number.isFinite(ref) && ref > 0 ? ((mine - ref) / ref) * 100 : null);
const fmt = (n, d = 6) => (Number.isFinite(n) ? n.toFixed(d) : '—');
const signed = (n) => (n == null ? '—' : `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`);

console.log(`\n本站 ${codes.length} 个币种 · source=${our.source} · 上游日期 ${String(our.asOf).slice(0, 10)}`);

/* ---- 覆盖度 ---- */
const missingIso = ISO.filter((c) => !rates[c]);
const missingIsoNote = missingIso.map((c) => (QUARANTINE.has(c) ? `${c}(已下架)` : c));
const extras = codes.filter((c) => !ISO.includes(c));
console.log(`ISO 4217 法定货币覆盖：${ISO.length - missingIso.length}/${ISO.length}` +
  (missingIso.length ? `，缺 ${missingIsoNote.join(' ')}` : ''));
console.log(`非 ISO 法定代码（地区性/历史/特殊）：${extras.join(' ') || '无'}`);
const missingFunds = FUNDS.filter((c) => !rates[c]);
console.log(`贵金属/基金代码：缺 ${missingFunds.length} 个（${missingFunds.slice(0, 8).join(' ')}…）`);

/* ---- 交叉核对 ---- */
const rows = [];
for (const code of codes) {
  const mine = rates[code];
  const a = refs.fawaz?.[code];
  const b = refs.float?.[code];
  const c = refs.ecb?.[code];
  const list = [a, b, c].filter((v) => Number.isFinite(v));
  if (!list.length) continue;
  const consensus = list.length >= 2 ? list.reduce((s, v) => s + v, 0) / list.length : list[0];
  const refSpread = list.length >= 2 ? (Math.max(...list) - Math.min(...list)) / consensus * 100 : 0;
  rows.push({ code, mine, a, b, c, consensus, refSpread, dev: pct(mine, consensus) });
}

const strict = rows
  .filter((r) => Number.isFinite(r.dev) && Math.abs(r.dev) > 5 && r.refSpread < 0.5)
  .sort((x, y) => Math.abs(y.dev) - Math.abs(x.dev));
const accepted = strict.filter((r) => ACCEPTED.has(r.code));
const flagged = strict.filter((r) => !ACCEPTED.has(r.code));
const divergent = rows
  .filter((r) => r.refSpread >= 0.5)
  .sort((x, y) => y.refSpread - x.refSpread);

const absDevs = rows.map((r) => Math.abs(r.dev)).filter(Number.isFinite).sort((x, y) => x - y);
const median = absDevs[Math.floor(absDevs.length / 2)] ?? 0;
console.log(`可核对 ${rows.length} 个币种：偏差中位数 ${median.toFixed(3)}%，` +
  `>1% 的有 ${rows.filter((r) => Math.abs(r.dev) > 1).length} 个，>5% 且参考源一致的有 ${flagged.length} 个`);

/* ---- 主流币种明细 ---- */
console.log('\n主流币种（USD 基准）：');
console.log('代码   本站           ECB          fawaz        floatrates    最大偏差');
for (const code of MAJORS) {
  const r = rows.find((item) => item.code === code);
  if (!r) continue;
  const devs = [r.a, r.b, r.c].filter(Number.isFinite).map((v) => Math.abs(pct(r.mine, v)));
  console.log(
    code.padEnd(5),
    fmt(r.mine).padStart(12),
    fmt(r.c).padStart(12),
    fmt(r.a).padStart(12),
    fmt(r.b).padStart(12),
    (devs.length ? `${Math.max(...devs).toFixed(3)}%` : '—').padStart(10),
  );
}

/* ---- 异常与分歧 ---- */
if (flagged.length) {
  console.log('\n⚠️  本站与“参考源共识”偏差 >5% 的币种（建议不要当成交价）：');
  for (const r of flagged) {
    console.log(`  ${r.code}  本站 ${fmt(r.mine)}  共识 ${fmt(r.consensus)}  ${signed(r.dev)}  ` +
      `(fawaz ${fmt(r.a)} / float ${fmt(r.b)})`);
  }
}
if (accepted.length) {
  console.log('\nℹ️  已知口径差异（不判失败）：');
  for (const r of accepted) {
    console.log(`  ${r.code}  本站 ${fmt(r.mine)}  共识 ${fmt(r.consensus)}  ${signed(r.dev)}  — ${ACCEPTED.get(r.code)}`);
  }
}
if (divergent.length) {
  console.log('\nℹ️  参考源之间本身就打架的币种（口径不同，不做判定）：');
  for (const r of divergent.slice(0, 6)) {
    console.log(`  ${r.code}  本站 ${fmt(r.mine)}  fawaz ${fmt(r.a)} / float ${fmt(r.b)}  源间差 ${r.refSpread.toFixed(2)}%`);
  }
}

/* ---- 结构自洽 ---- */
const pegGroups = {};
for (const [code, value] of Object.entries(rates)) {
  if (code === 'USD') continue;
  (pegGroups[value] ||= []).push(code);
}
const pegs = Object.entries(pegGroups).filter(([, list]) => list.length > 1 && list.length < 5);
console.log('\n同值币种（法定钉住，非脏数据）：' +
  (pegs.map(([v, list]) => `${list.join('/')}=${v}`).join('；') || '无'));

console.log('\n结论：' + (flagged.length
  ? `${flagged.length} 个币种与共识偏离较大，其余可用。`
  : `所有币种均在 5% 共识区间内${accepted.length ? `（${accepted.length} 个已接受的口径差异除外）` : ''}。`));

process.exit(flagged.length ? 1 : 0);
