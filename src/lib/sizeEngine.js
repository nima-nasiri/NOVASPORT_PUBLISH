// موتور پیشنهاد سایز و مدیریت موجودی بر اساس سایز و رنگ (Variant Inventory)
// سازگار با ساختار جدید variants و همچنین جدول‌های سایزبندی قدیمی

export const NO_SUITABLE_SIZE_MESSAGE =
  'متأسفیم، در حال حاضر سایز مناسب این اندازه‌ها را موجود نداریم.';

export const MEASURES = {
  waist:      { label: 'دور کمر',        unit: 'cm', hint: 'باریک‌ترین نقطهٔ کمر، بدون فشار دادن متر.' },
  hip:        { label: 'دور باسن',       unit: 'cm', hint: 'برجسته‌ترین قسمت باسن، پاها جفت.' },
  thigh:      { label: 'دور ران',        unit: 'cm', hint: 'پهن‌ترین قسمت بالای ران، ایستاده.' },
  calf:       { label: 'دور ساق پا',     unit: 'cm', hint: 'برجسته‌ترین قسمت ساق پا.' },
  leg:        { label: 'طول پا',         unit: 'cm', hint: 'از کمر تا مچ پا از کنارهٔ بیرونی پا.' },
  pantLength: { label: 'قد شلوار',       unit: 'cm', hint: 'از کمر تا مچ پا از کنارهٔ بیرونی پا.' },
  inseam:     { label: 'قد داخل پا',     unit: 'cm', hint: 'از کشالهٔ ران تا مچ پا.' },
  chest:      { label: 'دور سینه',       unit: 'cm', hint: 'دور برجسته‌ترین قسمت سینه.' },
  bust:       { label: 'دور سینه (تاپ/سوتین)', unit: 'cm', hint: 'دور برجسته‌ترین قسمت سینه.' },
  underbust:  { label: 'دور زیر سینه',   unit: 'cm', hint: 'دقیقاً زیر سینه، صاف و افقی.' },
  arm:        { label: 'دور بازو',       unit: 'cm', hint: 'پهن‌ترین قسمت بازو در حالت رها.' },
  shoulder:   { label: 'عرض شانه',       unit: 'cm', hint: 'از یک سر شانه تا سر دیگر.' },
  sleeve:     { label: 'طول آستین',      unit: 'cm', hint: 'از سرشانه تا مچ دست.' },
  length:     { label: 'قد لباس',        unit: 'cm', hint: 'از یقه/سرشانه تا پایین لباس.' },
  height:     { label: 'قد بدن',         unit: 'cm', hint: 'قد ایستاده بدون کفش.' },
};

export const FIT_OPTIONS = [
  { key: 'snug',   label: 'جذب (چسبان)',  desc: 'کمی تنگ‌تر و فرم‌دهنده' },
  { key: 'normal', label: 'معمولی',       desc: 'اندازهٔ استاندارد' },
  { key: 'loose',  label: 'آزاد (راحت)',  desc: 'کمی گشادتر و راحت' },
];

const FIT_IDEAL = { snug: 0.25, normal: 0.5, loose: 0.8 };

const COLOR_CODES = {
  'مشکی': 'BLK',
  'سیاه': 'BLK',
  'سفید': 'WHT',
  'آبی': 'BLU',
  'سرمه‌ای': 'NVY',
  'قرمز': 'RED',
  'زرشکی': 'MRN',
  'سبز': 'GRN',
  'زیتونی': 'OLV',
  'طوسی': 'GRY',
  'خاکستری': 'GRY',
  'ذغالی': 'CHR',
  'نارنجی': 'ORG',
  'زرد': 'YLW',
  'بنفش': 'PRP',
  'صورتی': 'PNK',
  'کرم': 'CRM',
  'بژ': 'BGE',
  'قهوه‌ای': 'BRN',
};

function shortHash(input) {
  let h = 2166136261;
  const s = String(input || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).toUpperCase().slice(0, 5);
}

function sanitizeToken(val) {
  return String(val || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .slice(0, 16);
}

function colorToken(color) {
  const c = String(color || '').trim();
  if (!c) return 'STD';
  if (COLOR_CODES[c]) return COLOR_CODES[c];
  const ascii = sanitizeToken(c);
  if (ascii.length >= 2) return ascii.slice(0, 6);
  return `C${shortHash(c)}`;
}

/**
 * Generates a deterministic, URL-safe, unique variantId for (productCode, size, color).
 */
export function generateVariantId(productCode, size, color = '') {
  const base = sanitizeToken(productCode) || 'PROD';
  const sz = sanitizeToken(size) || (size ? `S${shortHash(size)}` : 'STD');
  const col = colorToken(color);
  const raw = `${base}-${col}-${sz}`;
  return raw.slice(0, 128);
}

/**
 * Generates a unique, human-traceable SKU for each variant.
 */
export function generateVariantSku(productCode, size, color = '') {
  const base = String(productCode || 'SKU')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '')
    .slice(0, 32) || 'SKU';
  const sz = sanitizeToken(size) || (size ? `S${shortHash(size)}` : 'OS');
  const col = colorToken(color);
  return `${base}-${col}-${sz}`.slice(0, 96);
}

/**
 * Builds or synchronizes the full size × color variant matrix while preserving existing stock counts.
 */
export function buildVariantMatrix(productCode, sizes = [], colors = [], existingVariants = []) {
  const cleanSizes = [...new Set((sizes || []).map((s) => String(s || '').trim()).filter(Boolean))];
  const cleanColors = [...new Set((colors || []).map((c) => String(c || '').trim()).filter(Boolean))];

  const existingByPair = new Map();
  for (const v of existingVariants || []) {
    if (!v) continue;
    const key = `${String(v.size || '').trim()}|${String(v.color || '').trim()}`;
    existingByPair.set(key, v);
  }

  const sizeList = cleanSizes.length ? cleanSizes : [''];
  const colorList = cleanColors.length ? cleanColors : [''];
  if (!cleanSizes.length && !cleanColors.length) return [];

  const seenIds = new Set();
  const seenSkus = new Set();
  const result = [];

  for (const color of colorList) {
    for (const size of sizeList) {
      const pairKey = `${size}|${color}`;
      const prev = existingByPair.get(pairKey);

      let variantId = generateVariantId(productCode, size, color);
      if (seenIds.has(variantId)) {
        variantId = `${variantId}-${shortHash(`${pairKey}-${result.length}`)}`;
      }
      seenIds.add(variantId);

      let sku = (prev?.sku && String(prev.sku).trim()) || generateVariantSku(productCode, size, color);
      if (seenSkus.has(sku)) {
        sku = `${sku}-${result.length + 1}`;
      }
      seenSkus.add(sku);

      result.push({
        variantId,
        size,
        color,
        sku,
        stock: Math.max(0, Number(prev?.stock ?? 0) || 0),
        active: prev?.active !== false,
      });
    }
  }

  return result;
}

export function normalizeVariants(rawVariants, productCode = 'SKU') {
  if (!Array.isArray(rawVariants) || rawVariants.length === 0) return [];
  const seenIds = new Set();
  const seenSkus = new Set();
  return rawVariants
    .filter((v) => v && typeof v === 'object')
    .slice(0, 80)
    .map((v, idx) => {
      const size = String(v.size || '').trim().slice(0, 32);
      const color = String(v.color || '').trim().slice(0, 64);
      let variantId = String(v.variantId || '').trim() || generateVariantId(productCode, size, color);
      if (seenIds.has(variantId)) variantId = `${variantId}-${idx + 1}`;
      seenIds.add(variantId);

      let sku = String(v.sku || '').trim() || generateVariantSku(productCode, size, color);
      if (seenSkus.has(sku)) sku = `${sku}-${idx + 1}`;
      seenSkus.add(sku);

      return {
        variantId: variantId.slice(0, 128),
        size,
        color,
        sku: sku.slice(0, 96),
        stock: Math.max(0, Math.floor(Number(v.stock ?? 0) || 0)),
        active: v.active !== false,
      };
    });
}

const ONE_SIZE_TOKENS = new Set(['', 'تک‌سایز', 'تک سایز', 'فری‌سایز', 'فری سایز', 'OS', 'ONE SIZE', 'ONESIZE']);

function isOneSizeToken(val) {
  return ONE_SIZE_TOKENS.has(String(val || '').trim().toUpperCase());
}

function sizeMatches(variantSize, querySize) {
  const vs = String(variantSize || '').trim();
  const qs = String(querySize || '').trim();
  if (vs === qs) return true;
  return isOneSizeToken(vs) && isOneSizeToken(qs);
}

export function hasVariants(product) {
  return Array.isArray(product?.variants) && product.variants.length > 0;
}

export function getVariant(product, size, color = '') {
  if (!hasVariants(product)) return null;
  const s = String(size || '').trim();
  const c = String(color || '').trim();
  return (
    product.variants.find(
      (v) => sizeMatches(v.size, s) && String(v.color || '').trim() === c
    ) || null
  );
}

export function getVariantStock(product, size, color = '') {
  if (!product) return 0;
  if (hasVariants(product)) {
    const s = String(size || '').trim();
    const c = String(color || '').trim();
    const hasColors = product.variants.some((v) => String(v.color || '').trim() !== '');
    if (s && (!hasColors || c)) {
      const v = getVariant(product, s, hasColors ? c : '');
      if (!v || v.active === false) return 0;
      return Math.max(0, Number(v.stock ?? 0) || 0);
    }
    if (s) {
      return product.variants
        .filter((v) => v.active !== false && sizeMatches(v.size, s))
        .reduce((sum, v) => sum + Math.max(0, Number(v.stock ?? 0) || 0), 0);
    }
    if (c) {
      return product.variants
        .filter((v) => v.active !== false && String(v.color || '').trim() === c)
        .reduce((sum, v) => sum + Math.max(0, Number(v.stock ?? 0) || 0), 0);
    }
    return totalStock(product);
  }
  const map = sizeStockMap(product);
  if (map && size != null && map[size] != null) return Math.max(0, Number(map[size]) || 0);
  return Math.max(0, Number(product.stock ?? 0) || 0);
}

export function isVariantAvailable(product, size, color = '') {
  if (!product) return false;
  if (!hasVariants(product)) return isSizeAvailable(product, size);
  const v = getVariant(product, size, color);
  return Boolean(v && v.active !== false && Number(v.stock ?? 0) > 0);
}

export function defaultFieldsForCategory(cat = '', productName = '') {
  const c = `${String(cat || '')} ${String(productName || '')}`.toLowerCase();
  if (/legging|pant|jogger|short|tights|شلوار|ساپورت|لگ|جاگر|شورتک|lg|shlvar|shvrtk/.test(c)) {
    return ['waist', 'hip', 'thigh', 'leg'];
  }
  if (/bra|سوتین|نیم[\s‌]*تنه/.test(c)) {
    return ['bust', 'underbust'];
  }
  if (/sports-set|set|ست/.test(c)) {
    return ['chest', 'waist', 'hip', 'leg', 'length'];
  }
  if (/tshirt|tee|top|jacket|hoodie|sweatshirt|تیشرت|هودی|سویشرت|کاپشن|بلوز|تاپ|tyshrt|hody/.test(c)) {
    return ['chest', 'shoulder', 'sleeve', 'length'];
  }
  return ['waist', 'hip', 'leg'];
}

function isValidRangePair(pair) {
  if (!Array.isArray(pair) || pair.length < 2) return false;
  const min = Number(pair[0]);
  const max = Number(pair[1]);
  return Number.isFinite(min) && Number.isFinite(max) && min > 0 && max >= min;
}

// ساختار جدول: { measure_type:'body'|'garment', fields:[...], rows:[{size, <field>:[min,max], stock}] }
// سازگار با هم شیء بومی Firestore و هم رشته JSON قدیمی
export function parseSizeChart(raw) {
  if (!raw) return null;
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { return null; }
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.rows) || data.rows.length === 0) return null;
  const fields = Array.isArray(data.fields) && data.fields.length
    ? data.fields.filter((f) => typeof f === 'string' && f in MEASURES)
    : Object.keys(MEASURES).filter((k) => data.rows.some((r) => r && isValidRangePair(r[k])));
  if (!fields.length) return null;

  const activeFields = fields.filter((f) => data.rows.some((r) => r && isValidRangePair(r[f])));
  const hasMeasurements = activeFields.length > 0;
  const mType = data.measure_type || data.measureType;
  return {
    measure_type: mType === 'garment' ? 'garment' : 'body',
    fields,
    activeFields,
    hasMeasurements,
    rows: data.rows,
  };
}

export function hasValidSizeChart(product) {
  const chart = parseSizeChart(product?.sizeChart || product?.size_chart);
  return Boolean(chart && chart.hasMeasurements);
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && v !== '' && v != null && n > 0 ? n : null;
}

/**
 * خروجی:
 *  { status: 'no_chart'|'insufficient'|'none'|'match'|'between',
 *    options: [{ size, confidence, available }],
 *    unavailableMatches?: [{ size, confidence, available }],
 *    reason, used: [keys] }
 */
export function recommend(chart, measurements, fit = 'normal', product = null, color = null) {
  if (!chart || !chart.rows?.length || !chart.hasMeasurements) {
    return {
      status: 'no_chart',
      options: [],
      reason: 'برای این محصول هنوز جدول سایزبندی با بازه‌های اندازه‌گیری ثبت نشده است.',
      used: [],
    };
  }

  const candidateFields = chart.activeFields?.length ? chart.activeFields : chart.fields;
  const provided = candidateFields.filter((f) => num(measurements?.[f]) != null);
  if (!provided.length) {
    return { status: 'insufficient', options: [], reason: 'برای محاسبهٔ سایز، اندازه‌ها را وارد کنید.', used: [] };
  }

  const ideal = FIT_IDEAL[fit] ?? 0.5;

  const scored = chart.rows
    .map((row) => {
      let penalty = 0;
      let used = 0;
      let maxDeltaCm = 0;
      let maxRelativeOut = 0;
      for (const f of provided) {
        const r = row[f];
        if (!isValidRangePair(r)) continue;
        const min = Number(r[0]);
        const max = Number(r[1]);
        const span = Math.max(1, max - min);
        const effSpan = Math.max(4, span);
        const v = num(measurements[f]);
        if (v == null) continue;
        let pen;
        if (v < min) {
          const delta = min - v;
          const rel = delta / effSpan;
          maxDeltaCm = Math.max(maxDeltaCm, delta);
          maxRelativeOut = Math.max(maxRelativeOut, rel);
          pen = 0.35 + Math.pow(rel, 2) * 2.4;
        } else if (v > max) {
          const delta = v - max;
          const rel = delta / effSpan;
          maxDeltaCm = Math.max(maxDeltaCm, delta);
          maxRelativeOut = Math.max(maxRelativeOut, rel);
          pen = 0.35 + Math.pow(rel, 2) * 2.4;
        } else {
          pen = Math.pow((v - min) / span - ideal, 2);
        }
        penalty += pen;
        used += 1;
      }
      const score = used ? penalty / used : Infinity;
      const available = product
        ? isSizeAvailable(product, row.size, color || null)
        : row.stock == null
          ? true
          : Number(row.stock ?? 0) > 0;
      // تطابق قابل‌قبول: یا داخل بازه، یا با اختلاف منطقی نسبت به محدوده واقعی سایز
      const reasonableFit = Number.isFinite(score) && score <= 1.25 && maxRelativeOut <= 0.85 && maxDeltaCm <= 8;
      return { size: row.size, score, available, reasonableFit, maxDeltaCm };
    })
    .filter((s) => Number.isFinite(s.score))
    .sort((a, b) => a.score - b.score);

  if (!scored.length) {
    return {
      status: 'no_chart',
      options: [],
      reason: 'برای این محصول هنوز جدول سایزبندی با بازه‌های اندازه‌گیری ثبت نشده است.',
      used: provided,
    };
  }

  const toOption = (s) => ({
    size: s.size,
    available: s.available,
    confidence: Math.round(Math.max(15, Math.min(100, 100 * Math.exp(-s.score * 1.35)))),
  });

  const viable = scored.filter((s) => s.reasonableFit);
  const viableInStock = viable.filter((s) => s.available);

  if (!viable.length || !viableInStock.length) {
    return {
      status: 'none',
      options: [],
      unavailableMatches: viable.filter((s) => !s.available).map(toOption),
      used: provided,
      reason: NO_SUITABLE_SIZE_MESSAGE,
    };
  }

  const best = viableInStock[0];
  const second = viableInStock[1];
  const absoluteBest = viable[0];

  const chosen = chart.rows.find((r) => r.size === best.size) || {};
  let reason = buildReason(chosen, measurements, provided, fit);
  if (absoluteBest && absoluteBest.size !== best.size && !absoluteBest.available) {
    reason = `سایز ${absoluteBest.size} فعلاً ناموجود است؛ نزدیک‌ترین سایز موجود متناسب با اندازه‌های شما ${best.size} پیشنهاد شد. ${reason}`;
  }

  if (second && second.score - best.score < 0.14 && second.score < 0.9) {
    return { status: 'between', options: [toOption(best), toOption(second)], reason, used: provided };
  }

  return { status: 'match', options: [toOption(best)], reason, used: provided };
}

// --- موجودی هر سایز (از variants یا جدول سایزبندی) ---
export function sizeStockMap(product) {
  if (hasVariants(product)) {
    const map = {};
    for (const v of product.variants) {
      if (!v.size) continue;
      if (!(v.size in map)) map[v.size] = 0;
      if (v.active !== false) {
        map[v.size] += Math.max(0, Number(v.stock ?? 0) || 0);
      }
    }
    return map;
  }

  const chart = parseSizeChart(product?.size_chart || product?.sizeChart);
  if (product?.size_stock_enabled || product?.sizeStockEnabled) {
    if (!chart) return {};
    return Object.fromEntries(chart.rows.map((r) => [r.size, Number(r.stock ?? 0) || 0]));
  }
  if (!chart) return null;
  const entries = chart.rows.map((r) => [r.size, Number(r.stock ?? 0) || 0]);
  if (!entries.some(([, v]) => v > 0)) return null;
  return Object.fromEntries(entries);
}

// وضعیت موجودی: 'variants' | 'per_size' | 'total' | 'unset'
export function stockMode(product) {
  if (hasVariants(product)) return 'variants';
  if (product?.size_stock_enabled || product?.sizeStockEnabled) return 'per_size';
  const chart = parseSizeChart(product?.size_chart || product?.sizeChart);
  if (chart && chart.rows.some((r) => Number(r.stock) > 0)) return 'per_size';
  return Number(product?.stock ?? 0) > 0 ? 'total' : 'unset';
}

export function totalStock(product) {
  if (!product) return 0;
  if (hasVariants(product)) {
    return product.variants.reduce(
      (sum, v) => sum + (v.active !== false ? Math.max(0, Number(v.stock ?? 0) || 0) : 0),
      0
    );
  }
  const map = sizeStockMap(product);
  if (!map) return Math.max(0, Number(product?.stock ?? 0) || 0);
  return Object.values(map).reduce((a, b) => a + b, 0);
}

export function isSizeAvailable(product, size, color = null) {
  if (!product) return false;
  if (hasVariants(product)) {
    const s = String(size || '').trim();
    const hasColors = product.variants.some((v) => String(v.color || '').trim() !== '');
    if (color != null && color !== '' && hasColors) {
      return isVariantAvailable(product, s, color);
    }
    return product.variants.some(
      (v) => v.active !== false && sizeMatches(v.size, s) && Number(v.stock ?? 0) > 0
    );
  }
  const map = sizeStockMap(product);
  if (!map) return totalStock(product) > 0;
  const v = map[size];
  return v == null ? true : v > 0;
}

export function isColorAvailable(product, color, size = null) {
  if (!product) return false;
  if (hasVariants(product)) {
    const c = String(color || '').trim();
    if (size != null && size !== '') {
      return isVariantAvailable(product, size, c);
    }
    return product.variants.some(
      (v) => v.active !== false && String(v.color || '').trim() === c && Number(v.stock ?? 0) > 0
    );
  }
  return totalStock(product) > 0;
}

function buildReason(row, measurements, provided, fit) {
  const fitLabel = FIT_OPTIONS.find((f) => f.key === fit)?.label || 'معمولی';
  const parts = [];
  for (const f of provided) {
    const r = row[f];
    if (!Array.isArray(r)) continue;
    const v = num(measurements[f]);
    const label = MEASURES[f]?.label || f;
    if (v >= Number(r[0]) && v <= Number(r[1])) parts.push(`${label} شما (${v}) داخل محدودهٔ این سایز است`);
    else if (v < Number(r[0])) parts.push(`${label} شما (${v}) کمی کمتر از این سایز است`);
    else parts.push(`${label} شما (${v}) کمی بیشتر از این سایز است`);
  }
  return `با ترجیح «${fitLabel}» — ` + parts.join('؛ ') + '.';
}