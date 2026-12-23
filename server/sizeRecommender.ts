import { GoogleGenAI } from '@google/genai';

export interface SizeChartRow {
  size: string;
  ranges: Record<string, [number, number]>;
}

export interface ParsedSizeChart {
  measureType: 'body' | 'garment';
  fields: string[];
  activeFields: string[];
  rows: SizeChartRow[];
  hasMeasurements: boolean;
}

export type SizeRecommendStatus =
  | 'match'
  | 'between'
  | 'none'
  | 'insufficient'
  | 'no_chart';

export type FitPreference = 'snug' | 'normal' | 'loose';

export interface SizeRecommendationOption {
  size: string;
  confidence: number;
  available: boolean;
  stock: number | null;
  distance: number;
  outOfRange: string[];
}

export interface SizeRecommendationResult {
  ok: boolean;
  status: SizeRecommendStatus;
  source: 'gemini_ai' | 'fallback_chart_engine' | 'rules';
  aiUsed: boolean;
  fallbackReason?: string;
  recommendedSizes: string[];
  suggestedSize: string | null;
  confidence: number;
  reason: string;
  followUpQuestions: string[];
  availableSizes: string[];
  unavailableMatches: Array<{ size: string; confidence: number }>;
  options: SizeRecommendationOption[];
  requiresCustomerConfirmation: true;
}

export const NO_SUITABLE_SIZE_MESSAGE =
  'متأسفیم، در حال حاضر سایز موجود و متناسب با این اندازه‌ها در انبار نداریم.';

const MEASURE_LABELS: Record<string, string> = {
  waist: 'دور کمر',
  hip: 'دور باسن',
  thigh: 'دور ران',
  calf: 'دور ساق پا',
  leg: 'طول پا',
  pantLength: 'قد شلوار',
  inseam: 'قد داخل پا',
  chest: 'دور سینه',
  bust: 'دور سینه',
  underbust: 'دور زیر سینه',
  arm: 'دور بازو',
  shoulder: 'عرض شانه',
  sleeve: 'طول آستین',
  length: 'قد لباس',
  height: 'قد بدن',
};

const FIT_LABELS: Record<FitPreference, string> = {
  snug: 'جذب (چسبان)',
  normal: 'معمولی (استاندارد)',
  loose: 'آزاد (راحت)',
};

const FIT_IDEAL: Record<FitPreference, number> = {
  snug: 0.25,
  normal: 0.5,
  loose: 0.8,
};

function parseRange(val: unknown): [number, number] | null {
  if (val == null || val === '') return null;
  if (Array.isArray(val) && val.length === 2) {
    const a = Number(val[0]);
    const b = Number(val[1]);
    if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0) {
      return a <= b ? [a, b] : [b, a];
    }
    return null;
  }
  const s = String(val).trim();
  const match = s.match(/^(\d+(?:\.\d+)?)\s*[-–~]\s*(\d+(?:\.\d+)?)$/);
  if (match) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0) {
      return a <= b ? [a, b] : [b, a];
    }
  }
  const single = Number(s);
  if (Number.isFinite(single) && single > 0) {
    return [single, single];
  }
  return null;
}

export function parseProductSizeChart(raw: unknown): ParsedSizeChart | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawRows = Array.isArray(obj.rows) ? obj.rows : [];
  if (rawRows.length === 0) return null;

  const declaredFields = Array.isArray(obj.fields)
    ? obj.fields.map((f) => String(f || '').trim()).filter(Boolean)
    : [];
  const discoveredFields = new Set<string>();
  const rows: SizeChartRow[] = [];

  for (const r of rawRows) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
    const row = r as Record<string, unknown>;
    const size = String(row.size || '').trim();
    if (!size) continue;
    const ranges: Record<string, [number, number]> = {};
    for (const [k, v] of Object.entries(row)) {
      if (k === 'size' || k === 'stock' || k === 'active') continue;
      const parsed = parseRange(v);
      if (parsed) {
        ranges[k] = parsed;
        discoveredFields.add(k);
      }
    }
    rows.push({ size, ranges });
  }

  if (rows.length === 0) return null;
  const fields = declaredFields.length > 0 ? declaredFields : [...discoveredFields];
  const activeFields = fields.filter((f) => rows.some((row) => Boolean(row.ranges[f])));

  return {
    measureType: obj.measure_type === 'garment' ? 'garment' : 'body',
    fields,
    activeFields,
    rows,
    hasMeasurements: activeFields.length > 0,
  };
}

export interface InStockVariantSummary {
  size: string;
  stock: number;
}

export function computeAuthoritativeInStockSizes(
  product: Record<string, unknown>,
  liveVariants: Array<Record<string, unknown>>,
  selectedColor = ''
): { inStockSizes: string[]; stockBySize: Map<string, number> } {
  const cleanColor = String(selectedColor || '').trim();
  const stockBySize = new Map<string, number>();

  const sourceVariants =
    liveVariants.length > 0
      ? liveVariants
      : Array.isArray(product.variants)
        ? (product.variants as Array<Record<string, unknown>>)
        : [];

  if (sourceVariants.length > 0) {
    for (const v of sourceVariants) {
      if (!v || v.active === false) continue;
      const size = String(v.size || '').trim();
      if (!size || size === 'تک‌سایز') continue;
      const color = String(v.color || '').trim();
      if (cleanColor && color && color !== cleanColor) continue;
      const qty = Math.max(0, Math.floor(Number(v.stock ?? 0) || 0));
      stockBySize.set(size, (stockBySize.get(size) || 0) + qty);
    }
    const inStockSizes = [...stockBySize.entries()]
      .filter(([, qty]) => qty > 0)
      .map(([sz]) => sz);
    return { inStockSizes, stockBySize };
  }

  // Fallback for legacy products without variants array/subcollection
  const sizes = Array.isArray(product.sizes)
    ? product.sizes.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  const totalStock = Math.max(0, Math.floor(Number(product.stock ?? 0) || 0));
  if (totalStock > 0 && sizes.length > 0) {
    for (const sz of sizes) {
      stockBySize.set(sz, totalStock);
    }
    return { inStockSizes: [...new Set(sizes)], stockBySize };
  }
  return { inStockSizes: [], stockBySize };
}

export function computeChartRecommendation(
  chart: ParsedSizeChart,
  measurements: Record<string, number>,
  fit: FitPreference,
  inStockSizes: string[],
  stockBySize: Map<string, number>
): {
  status: SizeRecommendStatus;
  options: SizeRecommendationOption[];
  unavailableMatches: Array<{ size: string; confidence: number }>;
  reason: string;
} {
  const inStockSet = new Set(inStockSizes);
  const idealPos = FIT_IDEAL[fit] ?? 0.5;
  const activeFields = chart.activeFields.filter(
    (f) => Number.isFinite(measurements[f]) && measurements[f] >= 10 && measurements[f] <= 350
  );

  if (activeFields.length === 0) {
    return {
      status: 'insufficient',
      options: [],
      unavailableMatches: [],
      reason: 'اندازه‌های عددی معتبر برای مقایسه با جدول سایزبندی این محصول وارد نشده است.',
    };
  }

  const scored: SizeRecommendationOption[] = [];
  for (const row of chart.rows) {
    let used = 0;
    let totalPenalty = 0;
    const outOfRange: string[] = [];

    for (const f of activeFields) {
      const range = row.ranges[f];
      if (!range) continue;
      used += 1;
      const [lo, hi] = range;
      const val = measurements[f];
      const span = Math.max(1, hi - lo);

      if (val >= lo && val <= hi) {
        const pos = hi === lo ? 0.5 : (val - lo) / span;
        totalPenalty += Math.abs(pos - idealPos) * 0.45;
      } else {
        const gap = val < lo ? lo - val : val - hi;
        const normGap = gap / Math.max(2, span * 0.65);
        totalPenalty += 0.9 + normGap * 1.4;
        outOfRange.push(MEASURE_LABELS[f] || f);
      }
    }

    if (used === 0) continue;
    const avgDist = totalPenalty / used;
    const confidence = Math.max(0, Math.min(99, Math.round(100 * Math.exp(-avgDist * 0.85))));
    scored.push({
      size: row.size,
      confidence,
      available: inStockSet.has(row.size),
      stock: stockBySize.has(row.size) ? stockBySize.get(row.size)! : null,
      distance: Number(avgDist.toFixed(3)),
      outOfRange,
    });
  }

  scored.sort((a, b) => a.distance - b.distance);

  const goodMatches = scored.filter((s) => s.confidence >= 50 && s.distance <= 1.25);
  const availableGood = goodMatches.filter((s) => s.available);
  const unavailableMatches = goodMatches
    .filter((s) => !s.available)
    .slice(0, 2)
    .map((s) => ({ size: s.size, confidence: s.confidence }));

  if (availableGood.length === 0) {
    return {
      status: 'none',
      options: [],
      unavailableMatches,
      reason:
        unavailableMatches.length > 0
          ? `${NO_SUITABLE_SIZE_MESSAGE} نزدیک‌ترین سایز (${unavailableMatches.map((m) => m.size).join(' / ')}) فعلاً ناموجود است.`
          : NO_SUITABLE_SIZE_MESSAGE,
    };
  }

  const top = availableGood[0];
  const second = availableGood[1];
  const isBetween =
    Boolean(second) &&
    Math.abs(second.distance - top.distance) <= 0.25 &&
    second.confidence >= 50;

  if (isBetween && second) {
    return {
      status: 'between',
      options: [top, second],
      unavailableMatches,
      reason: `اندازه‌های شما بین دو سایز موجود ${top.size} و ${second.size} قرار دارد (با توجه به فیت ${FIT_LABELS[fit]}).`,
    };
  }

  return {
    status: 'match',
    options: [top],
    unavailableMatches,
    reason:
      top.outOfRange.length === 0
        ? `سایز ${top.size} کاملاً در بازهٔ اندازه‌های شما برای فیت ${FIT_LABELS[fit]} قرار دارد.`
        : `نزدیک‌ترین سایز موجود ${top.size} است (کمی اختلاف در ${top.outOfRange.join('، ')}).`,
  };
}

export interface GeminiClientAdapter {
  generateJson: (input: {
    systemInstruction: string;
    prompt: string;
    schema: Record<string, unknown>;
  }) => Promise<unknown>;
}

export function createDefaultGeminiAdapter(apiKey: string): GeminiClientAdapter {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });

  return {
    async generateJson({ systemInstruction, prompt, schema }) {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        store: false,
        system_instruction: systemInstruction,
        input: prompt,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema,
        },
      });
      const text = String(interaction.output_text || '').trim();
      if (!text) {
        throw new Error('empty_ai_response');
      }
      return JSON.parse(text);
    },
  };
}

const AI_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    status: {
      type: 'string',
      enum: ['match', 'between', 'none', 'insufficient'],
    },
    recommendedSizes: {
      type: 'array',
      items: { type: 'string' },
    },
    confidence: {
      type: 'number',
    },
    reason: {
      type: 'string',
    },
    followUpQuestions: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: ['status', 'recommendedSizes', 'confidence', 'reason', 'followUpQuestions'],
};

function sanitizeMeasurementsInput(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[a-zA-Z]{2,24}$/.test(k)) continue;
    const n = Number(v);
    if (Number.isFinite(n) && n >= 10 && n <= 350) {
      out[k] = Math.round(n * 10) / 10;
    }
  }
  return out;
}

export async function recommendSizeWithAiAndFallback(params: {
  product: Record<string, unknown>;
  liveVariants: Array<Record<string, unknown>>;
  selectedColor?: string;
  measurements: unknown;
  fit?: unknown;
  aiAdapter?: GeminiClientAdapter | null;
  apiKey?: string;
}): Promise<SizeRecommendationResult> {
  const fit: FitPreference =
    params.fit === 'snug' || params.fit === 'loose' ? params.fit : 'normal';
  const measurements = sanitizeMeasurementsInput(params.measurements);
  const { inStockSizes, stockBySize } = computeAuthoritativeInStockSizes(
    params.product,
    params.liveVariants,
    params.selectedColor || ''
  );
  const chart = parseProductSizeChart(params.product.sizeChart || params.product.size_chart);

  // 1) If product has NO numeric measurement chart, never hallucinate a size
  if (!chart || !chart.hasMeasurements) {
    return {
      ok: true,
      status: 'no_chart',
      source: 'rules',
      aiUsed: false,
      recommendedSizes: [],
      suggestedSize: null,
      confidence: 0,
      reason:
        'جدول اندازه‌گیری عددی (بازهٔ حداقل و حداکثر) برای این محصول در پنل مدیریت تکمیل نشده است. بنابراین بدون اطلاعات واقعی سایزی حدس زده نمی‌شود؛ لطفاً سایز خود را از میان سایزهای موجود انتخاب کنید.',
      followUpQuestions: [
        'لطفاً دور سینه، عرض شانه یا سایر اندازه‌های خود را ثبت کنید تا مدیر فروشگاه پیش از تأیید سفارش تطابق آن را بررسی کند.',
      ],
      availableSizes: inStockSizes,
      unavailableMatches: [],
      options: [],
      requiresCustomerConfirmation: true,
    };
  }

  // 2) If customer has zero in-stock sizes for this product/color
  if (inStockSizes.length === 0) {
    return {
      ok: true,
      status: 'none',
      source: 'rules',
      aiUsed: false,
      recommendedSizes: [],
      suggestedSize: null,
      confidence: 0,
      reason: params.selectedColor
        ? `در حال حاضر هیچ سایزی برای رنگ «${params.selectedColor}» موجود نیست.`
        : 'در حال حاضر هیچ سایزی از این محصول در انبار موجود نیست.',
      followUpQuestions: [],
      availableSizes: [],
      unavailableMatches: [],
      options: [],
      requiresCustomerConfirmation: true,
    };
  }

  // 3) Check whether customer provided the chart's active fields
  const missingFields = chart.activeFields.filter((f) => !(f in measurements));
  if (missingFields.length > 0) {
    const providedCount = chart.activeFields.length - missingFields.length;
    if (providedCount === 0 || missingFields.length >= chart.activeFields.length) {
      return {
        ok: true,
        status: 'insufficient',
        source: 'rules',
        aiUsed: false,
        recommendedSizes: [],
        suggestedSize: null,
        confidence: 0,
        reason: 'برای پیشنهاد دقیق سایز، تکمیل اندازه‌های جدول این محصول لازم است.',
        followUpQuestions: missingFields.map(
          (f) => `لطفاً مقدار «${MEASURE_LABELS[f] || f}» خود را بر حسب سانتی‌متر وارد کنید.`
        ),
        availableSizes: inStockSizes,
        unavailableMatches: [],
        options: [],
        requiresCustomerConfirmation: true,
      };
    }
  }

  // 4) Always compute deterministic chart-engine baseline (used both for validation & transparent fallback)
  const baseline = computeChartRecommendation(chart, measurements, fit, inStockSizes, stockBySize);
  const inStockSet = new Set(inStockSizes);
  const chartSizeSet = new Set(chart.rows.map((r) => r.size));

  // If no adapter provided and no env key, transparently fall back to real chart engine
  const effectiveKey = String(params.apiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
  const adapter =
    params.aiAdapter !== undefined
      ? params.aiAdapter
      : effectiveKey
        ? createDefaultGeminiAdapter(effectiveKey)
        : null;

  if (!adapter) {
    return {
      ok: true,
      status: baseline.status,
      source: 'fallback_chart_engine',
      aiUsed: false,
      fallbackReason: 'ai_not_configured',
      recommendedSizes: baseline.options.map((o) => o.size),
      suggestedSize: baseline.options[0]?.size || null,
      confidence: baseline.options[0]?.confidence || 0,
      reason: `${baseline.reason} (محاسبه‌شده با موتور واقعی جدول سایزبندی)`,
      followUpQuestions:
        missingFields.length > 0
          ? missingFields.map(
              (f) => `برای دقت بالاتر، مقدار «${MEASURE_LABELS[f] || f}» را هم وارد کنید.`
            )
          : [],
      availableSizes: inStockSizes,
      unavailableMatches: baseline.unavailableMatches,
      options: baseline.options,
      requiresCustomerConfirmation: true,
    };
  }

  // 5) Build strictly grounded prompt containing ONLY real chart rows + real in-stock sizes
  const chartForPrompt = chart.rows.map((r) => ({
    size: r.size,
    inStock: inStockSet.has(r.size),
    stock: stockBySize.get(r.size) ?? 0,
    ranges: r.ranges,
  }));

  const systemInstruction = [
    'شما مشاور تخصصی سایزبندی فروشگاه پوشاک ورزشی NOVA SPORT هستید.',
    'قوانین قطعی و غیرقابل تخطی:',
    '1. فقط از میان سایزهای داخل جدول محصول که inStock=true دارند پیشنهاد بده.',
    '2. هرگز سایزی که در جدول نیست یا موجودی آن صفر است (inStock=false) را پیشنهاد نده.',
    '3. اگر هیچ سایز موجودی متناسب نیست، status را "none" و recommendedSizes را آرایه خالی [] برگردان.',
    '4. اگر اندازه‌های کاربر برای تصمیم‌گیری ناکافی است، status را "insufficient" بگذار و سؤال‌های کوتاه و مشخص فارسی در followUpQuestions بنویس.',
    '5. دلیل انتخاب را در یک تا دو جمله کوتاه، شفاف و کاملاً فارسی در فیلد reason بنویس.',
    '6. هیچ PII یا اطلاعات اضافی تولید نکن و فقط JSON معتبر مطابق schema برگردان.',
  ].join('\n');

  const prompt = JSON.stringify({
    productName: String(params.product.name || '').slice(0, 120),
    measureType: chart.measureType,
    fitPreference: fit,
    customerMeasurementsCm: measurements,
    missingChartFields: missingFields,
    authoritativeInStockSizes: inStockSizes,
    sizeChart: chartForPrompt,
  });

  try {
    const raw = (await adapter.generateJson({
      systemInstruction,
      prompt,
      schema: AI_RESPONSE_SCHEMA,
    })) as Record<string, unknown>;

    const aiStatus = String(raw?.status || '');
    const rawSizes = Array.isArray(raw?.recommendedSizes)
      ? raw.recommendedSizes.map((s) => String(s || '').trim()).filter(Boolean)
      : [];
    const aiReason = String(raw?.reason || '').trim().slice(0, 420);
    const aiQuestions = Array.isArray(raw?.followUpQuestions)
      ? raw.followUpQuestions
          .map((q) => String(q || '').trim().slice(0, 160))
          .filter(Boolean)
          .slice(0, 4)
      : [];
    const aiConfidenceRaw = Number(raw?.confidence);
    const aiConfidence = Number.isFinite(aiConfidenceRaw)
      ? Math.max(0, Math.min(99, Math.round(aiConfidenceRaw)))
      : baseline.options[0]?.confidence || 0;

    // Validate every size strictly against BOTH chart and real in-stock variants
    const validSizes = [...new Set(rawSizes)].filter(
      (s) => inStockSet.has(s) && chartSizeSet.has(s)
    );
    const hallucinatedOrOos = rawSizes.some((s) => !inStockSet.has(s) || !chartSizeSet.has(s));

    if (aiStatus === 'insufficient') {
      return {
        ok: true,
        status: 'insufficient',
        source: 'gemini_ai',
        aiUsed: true,
        recommendedSizes: [],
        suggestedSize: null,
        confidence: 0,
        reason: aiReason || 'اطلاعات واردشده برای پیشنهاد دقیق سایز کافی نیست.',
        followUpQuestions:
          aiQuestions.length > 0
            ? aiQuestions
            : missingFields.map(
                (f) => `لطفاً مقدار «${MEASURE_LABELS[f] || f}» را وارد کنید.`
              ),
        availableSizes: inStockSizes,
        unavailableMatches: baseline.unavailableMatches,
        options: [],
        requiresCustomerConfirmation: true,
      };
    }

    if (aiStatus === 'none' && !hallucinatedOrOos) {
      return {
        ok: true,
        status: 'none',
        source: 'gemini_ai',
        aiUsed: true,
        recommendedSizes: [],
        suggestedSize: null,
        confidence: 0,
        reason: aiReason || baseline.reason || NO_SUITABLE_SIZE_MESSAGE,
        followUpQuestions: aiQuestions,
        availableSizes: inStockSizes,
        unavailableMatches: baseline.unavailableMatches,
        options: [],
        requiresCustomerConfirmation: true,
      };
    }

    // Reject hallucinated / OOS suggestions or invalid statuses → transparent fallback to chart engine
    if (
      hallucinatedOrOos ||
      validSizes.length === 0 ||
      (aiStatus !== 'match' && aiStatus !== 'between')
    ) {
      return {
        ok: true,
        status: baseline.status,
        source: 'fallback_chart_engine',
        aiUsed: false,
        fallbackReason: hallucinatedOrOos ? 'ai_output_rejected_unavailable_size' : 'ai_invalid_output',
        recommendedSizes: baseline.options.map((o) => o.size),
        suggestedSize: baseline.options[0]?.size || null,
        confidence: baseline.options[0]?.confidence || 0,
        reason: `${baseline.reason} (پیشنهاد هوش مصنوعی پس از بررسی موجودی و جدول رد شد و از موتور واقعی جدول سایزبندی استفاده شد.)`,
        followUpQuestions: aiQuestions,
        availableSizes: inStockSizes,
        unavailableMatches: baseline.unavailableMatches,
        options: baseline.options,
        requiresCustomerConfirmation: true,
      };
    }

    const baseBySize = new Map(baseline.options.map((o) => [o.size, o]));
    const options: SizeRecommendationOption[] = validSizes.slice(0, 2).map((sz, idx) => {
      const b = baseBySize.get(sz);
      return {
        size: sz,
        confidence: b?.confidence ?? (idx === 0 ? aiConfidence : Math.max(50, aiConfidence - 10)),
        available: true,
        stock: stockBySize.get(sz) ?? null,
        distance: b?.distance ?? 0,
        outOfRange: b?.outOfRange ?? [],
      };
    });

    return {
      ok: true,
      status: options.length > 1 || aiStatus === 'between' ? 'between' : 'match',
      source: 'gemini_ai',
      aiUsed: true,
      recommendedSizes: options.map((o) => o.size),
      suggestedSize: options[0].size,
      confidence: options[0].confidence,
      reason: aiReason || baseline.reason,
      followUpQuestions: aiQuestions,
      availableSizes: inStockSizes,
      unavailableMatches: baseline.unavailableMatches,
      options,
      requiresCustomerConfirmation: true,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'ai_error';
    return {
      ok: true,
      status: baseline.status,
      source: 'fallback_chart_engine',
      aiUsed: false,
      fallbackReason: errMsg.slice(0, 64),
      recommendedSizes: baseline.options.map((o) => o.size),
      suggestedSize: baseline.options[0]?.size || null,
      confidence: baseline.options[0]?.confidence || 0,
      reason: `${baseline.reason} (سرویس هوش مصنوعی موقتاً در دسترس نبود و از موتور واقعی جدول سایزبندی استفاده شد.)`,
      followUpQuestions: [],
      availableSizes: inStockSizes,
      unavailableMatches: baseline.unavailableMatches,
      options: baseline.options,
      requiresCustomerConfirmation: true,
    };
  }
}
