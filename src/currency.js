/** 货币元数据、交叉汇率与展示格式化 */

const NAMES = {
  USD: '美元', EUR: '欧元', CNY: '人民币', JPY: '日元', GBP: '英镑', HKD: '港币',
  KRW: '韩元', TWD: '新台币', SGD: '新加坡元', AUD: '澳元', CAD: '加元', CHF: '瑞士法郎',
  NZD: '新西兰元', SEK: '瑞典克朗', NOK: '挪威克朗', DKK: '丹麦克朗', ISK: '冰岛克朗',
  RUB: '卢布', INR: '印度卢比', THB: '泰铢', MYR: '马来西亚林吉特', IDR: '印尼盾',
  PHP: '菲律宾比索', VND: '越南盾', AED: '阿联酋迪拉姆', SAR: '沙特里亚尔', QAR: '卡塔尔里亚尔',
  KWD: '科威特第纳尔', BHD: '巴林第纳尔', OMR: '阿曼里亚尔', JOD: '约旦第纳尔', ILS: '以色列谢克尔',
  TRY: '土耳其里拉', EGP: '埃及镑', ZAR: '南非兰特', NGN: '尼日利亚奈拉', KES: '肯尼亚先令',
  GHS: '加纳塞地', MAD: '摩洛哥迪拉姆', TND: '突尼斯第纳尔', DZD: '阿尔及利亚第纳尔',
  BRL: '巴西雷亚尔', MXN: '墨西哥比索', ARS: '阿根廷比索', CLP: '智利比索', COP: '哥伦比亚比索',
  PEN: '秘鲁索尔', UYU: '乌拉圭比索', BOB: '玻利维亚诺', PYG: '巴拉圭瓜拉尼', DOP: '多米尼加比索',
  GTQ: '危地马拉格查尔', CRC: '哥斯达黎加科朗', JMD: '牙买加元', TTD: '特立尼达和多巴哥元',
  PLN: '波兰兹罗提', CZK: '捷克克朗', HUF: '匈牙利福林', RON: '罗马尼亚列伊', BGN: '保加利亚列弗',
  HRK: '克罗地亚库纳', RSD: '塞尔维亚第纳尔', UAH: '乌克兰格里夫纳', BYN: '白俄罗斯卢布',
  MDL: '摩尔多瓦列伊', GEL: '格鲁吉亚拉里', AMD: '亚美尼亚德拉姆', AZN: '阿塞拜疆马纳特',
  KZT: '哈萨克斯坦坚戈', MNT: '蒙古图格里克', UZS: '乌兹别克斯坦苏姆', PKR: '巴基斯坦卢比',
  BDT: '孟加拉塔卡', CDF: '刚果法郎', LKR: '斯里兰卡卢比', NPR: '尼泊尔卢比', MMK: '缅甸元', KHR: '柬埔寨瑞尔',
  LAK: '老挝基普', BND: '文莱元', MOP: '澳门元', FJD: '斐济元', PGK: '巴布亚新几内亚基那',
  XDR: '特别提款权', XOF: '西非法郎', XAF: '中非法郎', XPF: '太平洋法郎', MUR: '毛里求斯卢比', SCR: '塞舌尔卢比',
  BWP: '博茨瓦纳普拉', NAD: '纳米比亚元', MZN: '莫桑比克梅蒂卡尔', ZMW: '赞比亚克瓦查',
  MWK: '马拉维克瓦查', RWF: '卢旺达法郎', BIF: '布隆迪法郎', TZS: '坦桑尼亚先令',
  UGX: '乌干达先令', ETB: '埃塞俄比亚比尔', SOS: '索马里先令', SDG: '苏丹镑', LYD: '利比亚第纳尔',
  LBP: '黎巴嫩镑', SYP: '叙利亚镑', YER: '也门里亚尔', IQD: '伊拉克第纳尔', AFN: '阿富汗尼',
  IRR: '伊朗里亚尔', BTN: '不丹努尔特鲁姆', MVR: '马尔代夫拉菲亚', MGA: '马达加斯加阿里亚里',
  KMF: '科摩罗法郎', WST: '萨摩亚塔拉', TOP: '汤加潘加', VUV: '瓦努阿图瓦图', SBD: '所罗门群岛元',
  XCD: '东加勒比元', XCG: '加勒比盾', BSD: '巴哈马元', BBD: '巴巴多斯元', BZD: '伯利兹元', HNL: '洪都拉斯伦皮拉',
  NIO: '尼加拉瓜科多巴', ANG: '荷属安的列斯盾', AWG: '阿鲁巴弗罗林', KYD: '开曼元',
  BMD: '百慕大元', GIP: '直布罗陀镑', FKP: '福克兰群岛镑', SHP: '圣赫勒拿镑', JEP: '泽西岛镑',
  GGP: '根西岛镑', IMP: '马恩岛镑', SLL: '塞拉利昂利昂（旧）', LRD: '利比里亚元', GMD: '冈比亚达拉西',
  GNF: '几内亚法郎', GYD: '圭亚那元', CVE: '佛得角埃斯库多', STN: '圣多美和普林西比多布拉', AOA: '安哥拉宽扎',
  DJF: '吉布提法郎', ERN: '厄立特里亚纳克法', SSP: '南苏丹镑', LSL: '莱索托洛蒂',
  SZL: '斯威士兰里兰吉尼', TJS: '塔吉克斯坦索莫尼', KGS: '吉尔吉斯斯坦索姆', TMT: '土库曼斯坦马纳特',
  // 长尾币种：补齐中文名，避免下拉里只显示代码
  ALL: '阿尔巴尼亚列克', BAM: '波黑可兑换马克', CLF: '智利发展单位（UF）', CNH: '离岸人民币',
  CUP: '古巴比索', FOK: '法罗群岛克朗', HTG: '海地古德', KID: '基里巴斯元', MKD: '马其顿第纳尔',
  MRU: '毛里塔尼亚乌吉亚', PAB: '巴拿马巴尔博亚', SLE: '塞拉利昂利昂（新）', SRD: '苏里南元',
  TVD: '图瓦卢元', VES: '委内瑞拉玻利瓦尔',
};

export const POPULAR = [
  'USD', 'CNY', 'EUR', 'JPY', 'GBP', 'HKD', 'AUD', 'CAD', 'CHF', 'SGD',
  'KRW', 'TWD', 'THB', 'MYR', 'NZD', 'RUB', 'INR', 'AED', 'BRL', 'MXN',
];

export const nameOf = (code) => NAMES[code] || code;

export const isCurrencyCode = (value) =>
  typeof value === 'string' && /^[A-Z]{3}$/.test(value);

/** rates 为 USD 基准表，返回 from→to 汇率；缺失返回 null */
export function crossRate(rates, from, to) {
  if (!rates) return null;
  if (from === to) return 1;
  const f = from === 'USD' ? 1 : rates[from];
  const t = to === 'USD' ? 1 : rates[to];
  if (!Number.isFinite(f) || !Number.isFinite(t) || f <= 0 || t <= 0) return null;
  return t / f;
}

export function decimalsFor(rate) {
  const abs = Math.abs(rate);
  if (abs >= 1000) return 2;
  if (abs >= 100) return 2;
  if (abs >= 10) return 3;
  if (abs >= 1) return 4;
  if (abs >= 0.1) return 5;
  return 6;
}

const grouper = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

export function formatRate(rate, quote) {
  if (!Number.isFinite(rate)) return '—';
  return rate.toLocaleString('zh-CN', {
    minimumFractionDigits: decimalsFor(rate),
    maximumFractionDigits: decimalsFor(rate),
  });
}

export function formatMoney(amount) {
  if (!Number.isFinite(amount)) return '—';
  return grouper.format(amount);
}

export function formatPct(pct) {
  if (!Number.isFinite(pct)) return '—';
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

export const pairLabel = (base, quote) => `${base}/${quote}`;
