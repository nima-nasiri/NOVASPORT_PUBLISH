import { useState, useMemo, useEffect } from 'react';
import {
  MEASURES,
  NO_SUITABLE_SIZE_MESSAGE,
  parseSizeChart,
  recommend,
  isSizeAvailable,
} from '@/lib/sizeEngine';

function Slider({ label, value, set, min, max, unit }) {
  return (
    <div>
      <div className="flex justify-between items-baseline mb-1.5">
        <span className="text-xs text-muted-foreground font-mono-tech">{label}</span>
        <span className="font-mono-tech text-sm text-nova">
          {value || '—'} <span className="text-muted-foreground text-[10px]">{unit}</span>
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => set(Number(e.target.value))}
        className="w-full h-1 bg-card"
        style={{ accentColor: 'hsl(var(--nova))' }}
      />
    </div>
  );
}

/**
 * Product-grounded size assistant.
 * Reads ONLY the product's actual sizeChart and live available sizes (no hardcoded demo ranges).
 */
export default function SizeAssistant({ product = null, selectedColor = null, sizes = [], onPick, onChange }) {
  const chart = useMemo(
    () => parseSizeChart(product?.sizeChart || product?.size_chart),
    [product?.sizeChart, product?.size_chart]
  );
  const hasRealChart = Boolean(chart && chart.hasMeasurements);
  const activeFields = useMemo(
    () => (hasRealChart ? (chart.activeFields?.length ? chart.activeFields : chart.fields || []) : []),
    [hasRealChart, chart]
  );

  const [values, setValues] = useState({});

  useEffect(() => {
    if (!hasRealChart) return;
    setValues((prev) => {
      const next = { ...prev };
      for (const f of activeFields) {
        if (next[f] == null) {
          const sample = chart.rows.find((r) => r.ranges?.[f])?.ranges?.[f];
          if (sample) {
            next[f] = Math.round((sample[0] + sample[1]) / 2);
          }
        }
      }
      return next;
    });
  }, [hasRealChart, activeFields, chart]);

  useEffect(() => {
    onChange?.(values);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values]);

  const result = useMemo(() => {
    if (!hasRealChart) return null;
    return recommend(chart, values, 'normal', product, selectedColor || null);
  }, [hasRealChart, chart, values, product, selectedColor]);

  const topOption = result?.options?.find((o) => o.available !== false) || null;
  const rec = topOption?.size || null;
  const available = Boolean(
    rec &&
      (product ? isSizeAvailable(product, rec, selectedColor || null) : sizes.includes(rec))
  );

  if (!hasRealChart) {
    return (
      <div className="border border-border bg-card/50 p-5 sm:p-6">
        <div className="flex items-center gap-2 mb-3">
          <span className="w-2 h-2 bg-amber-400 rounded-full" />
          <h3 className="text-xs font-bold text-amber-300 tracking-wide">راهنمای سایزبندی محصول</h3>
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">
          جدول اندازه‌گیری عددی برای این محصول هنوز تکمیل نشده است؛ بنابراین پیشنهاد خودکار نمایش داده نمی‌شود. لطفاً از دکمهٔ «پیشنهاد هوشمند سایز» برای ثبت اندازه‌های خود و انتخاب دستی از میان سایزهای موجود استفاده کنید.
        </p>
      </div>
    );
  }

  return (
    <div className="border border-border bg-card/50 p-5 sm:p-6">
      <div className="flex items-center gap-2 mb-5">
        <span className="w-2 h-2 bg-nova rounded-full animate-pulse" />
        <h3 className="text-xs font-bold text-nova tracking-wide">دستیار سایز (بر اساس جدول واقعی محصول)</h3>
      </div>

      <div className="grid sm:grid-cols-2 gap-5">
        {activeFields.map((f) => {
          const allRanges = chart.rows.map((r) => r.ranges?.[f]).filter(Boolean);
          const min = Math.max(10, Math.floor(Math.min(...allRanges.map((r) => r[0])) - 6));
          const max = Math.min(350, Math.ceil(Math.max(...allRanges.map((r) => r[1])) + 6));
          const current = Number(values[f] ?? Math.round((min + max) / 2));
          return (
            <Slider
              key={f}
              label={MEASURES[f]?.label || f}
              value={current}
              set={(v) => setValues((prev) => ({ ...prev, [f]: v }))}
              min={min}
              max={max}
              unit={MEASURES[f]?.unit || 'cm'}
            />
          );
        })}
      </div>

      <div className="mt-6 flex items-center justify-between gap-4 border-t border-border pt-5">
        <div>
          <div className="text-[11px] text-muted-foreground">سایز پیشنهادی موجود</div>
          <div className={`font-display text-4xl mt-1 ${available ? 'text-nova' : 'text-sport'}`}>
            {rec || '—'}
          </div>
          {result?.status === 'none' ? (
            <div className="text-[11px] text-sport mt-1">{result.reason || NO_SUITABLE_SIZE_MESSAGE}</div>
          ) : available && rec ? (
            <div className="text-[11px] text-green-400 mt-1">{result.reason}</div>
          ) : null}
        </div>
        {available && rec && (
          <button
            type="button"
            onClick={() => onPick?.(rec)}
            className="px-5 h-12 bg-nova text-white font-mono-tech text-xs tracking-widest clip-speed hover:scale-105 transition-transform shrink-0"
          >
            انتخاب این سایز →
          </button>
        )}
      </div>
      <p className="text-[10px] text-muted-foreground mt-4 leading-relaxed">
        این پیشنهاد بر اساس جدول واقعی همین محصول و سایزهای دارای موجودی است. تأیید نهایی سایز پیش از افزودن به سبد خرید با شماست.
      </p>
    </div>
  );
}