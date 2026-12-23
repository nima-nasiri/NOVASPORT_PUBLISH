import { useEffect, useState } from 'react';
import { MEASURES, defaultFieldsForCategory, parseSizeChart } from '@/lib/sizeEngine';
import { toAsciiDigits } from '@/lib/currency';

// ویرایشگر جدول سایزبندی — خروجی به صورت شیء استاندارد جهت ذخیره مستقیم در Firestore
export default function SizeChartEditor({
  value,
  sizes = [],
  category = '',
  useVariants = false,
  onChange,
}) {
  const initialParsed = parseSizeChart(value);
  const [measureType, setMeasureType] = useState(initialParsed?.measure_type || 'body');
  const [fields, setFields] = useState(
    initialParsed?.fields?.length ? initialParsed.fields : defaultFieldsForCategory(category)
  );
  const [rows, setRows] = useState(() => {
    const base = sizes.length ? sizes : initialParsed?.rows?.map((r) => r.size) || ['S', 'M', 'L', 'XL'];
    const uniqueBase = [...new Set(base.filter(Boolean))];
    return uniqueBase.map((sz) => {
      const found = initialParsed?.rows?.find((r) => r.size === sz);
      return found ? { ...found, size: sz } : { size: sz, stock: 0 };
    });
  });
  const [newSizeLabel, setNewSizeLabel] = useState('');
  const [addingSize, setAddingSize] = useState(false);

  const emit = (mT, flds, rws) => {
    const cleanRows = rws.map((r) => {
      const out = { size: r.size, stock: Math.max(0, Number(r.stock) || 0) };
      flds.forEach((f) => {
        const v = r[f];
        if (Array.isArray(v) && v[0] !== '' && v[1] !== '' && v[0] != null && v[1] != null) {
          const n0 = Number(toAsciiDigits(String(v[0])).replace(/[,،٬]/g, '.'));
          const n1 = Number(toAsciiDigits(String(v[1])).replace(/[,،٬]/g, '.'));
          if (Number.isFinite(n0) && Number.isFinite(n1) && n0 > 0 && n1 > 0) {
            out[f] = n0 <= n1 ? [n0, n1] : [n1, n0];
          }
        }
      });
      return out;
    });
    if (!cleanRows.length) {
      onChange(null);
      return;
    }
    onChange({ measure_type: mT, fields: flds, rows: cleanRows });
  };

  const filledCellsCount = rows.reduce((sum, r) => {
    return (
      sum +
      fields.filter((f) => {
        const v = r[f];
        if (!Array.isArray(v) || v[0] === '' || v[1] === '' || v[0] == null || v[1] == null) return false;
        const n0 = Number(toAsciiDigits(String(v[0])));
        const n1 = Number(toAsciiDigits(String(v[1])));
        return Number.isFinite(n0) && Number.isFinite(n1) && n0 > 0 && n1 > 0;
      }).length
    );
  }, 0);

  // همگام‌سازی سایزهای جدید اضافه شده در فیلد سایزهای محصول بدون پاک کردن اندازه‌های قبلی
  const sizesKey = (sizes || []).join('|');
  useEffect(() => {
    const cleanSizes = [...new Set((sizes || []).map((s) => String(s || '').trim()).filter(Boolean))];
    if (!cleanSizes.length) return;
    setRows((prev) => {
      const existingSet = new Set(prev.map((r) => r.size));
      const additions = cleanSizes
        .filter((sz) => !existingSet.has(sz))
        .map((sz) => ({ size: sz, stock: 0 }));
      if (!additions.length) return prev;
      return [...prev, ...additions];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sizesKey]);

  // همگام‌سازی خودکار ستون‌های پیش‌فرض با تغییر دسته‌بندی (فقط وقتی هنوز عددی وارد نشده)
  useEffect(() => {
    if (!category || filledCellsCount > 0) return;
    const suggested = defaultFieldsForCategory(category);
    if (suggested.join('|') !== fields.join('|')) {
      setFields(suggested);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category]);

  const toggleField = (f) => {
    const next = fields.includes(f) ? fields.filter((x) => x !== f) : [...fields, f];
    setFields(next);
    emit(measureType, next, rows);
  };

  const setRange = (idx, field, pos, val) => {
    const next = rows.map((r, i) => {
      if (i !== idx) return r;
      const cur = Array.isArray(r[field]) ? [...r[field]] : ['', ''];
      cur[pos] = val;
      return { ...r, [field]: cur };
    });
    setRows(next);
    emit(measureType, fields, next);
  };

  const setStock = (idx, val) => {
    const next = rows.map((r, i) => (i === idx ? { ...r, stock: val } : r));
    setRows(next);
    emit(measureType, fields, next);
  };

  const confirmAddRow = () => {
    const label = newSizeLabel.trim();
    if (!label) return;
    if (rows.some((r) => r.size.toLowerCase() === label.toLowerCase())) {
      setNewSizeLabel('');
      setAddingSize(false);
      return;
    }
    const next = [...rows, { size: label, stock: 0 }];
    setRows(next);
    emit(measureType, fields, next);
    setNewSizeLabel('');
    setAddingSize(false);
  };

  const removeRow = (idx) => {
    const next = rows.filter((_, i) => i !== idx);
    setRows(next);
    emit(measureType, fields, next);
  };

  return (
    <div className="border border-border p-3 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">نوع اندازه‌گیری</label>
          <select
            value={measureType}
            onChange={(e) => {
              setMeasureType(e.target.value);
              emit(e.target.value, fields, rows);
            }}
            className="block mt-1 h-9 bg-card border border-border px-2 text-xs focus:border-nova outline-none"
          >
            <option value="body">اندازهٔ بدن</option>
            <option value="garment">اندازهٔ خود لباس</option>
          </select>
        </div>
        <div className="flex-1 min-w-[200px]">
          <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">اندازه‌های لازم</label>
          <div className="flex flex-wrap gap-1.5 mt-1">
            {Object.entries(MEASURES).map(([k, m]) => (
              <button
                key={k}
                type="button"
                onClick={() => toggleField(k)}
                className={`px-2 h-7 text-[11px] border ${
                  fields.includes(k)
                    ? 'border-nova text-nova bg-nova/10'
                    : 'border-border text-muted-foreground'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {useVariants && (
        <p className="text-[11px] text-muted-foreground leading-relaxed">
          موجودی دقیق هر ترکیب سایز و رنگ در بخش «موجودی ترکیبی سایز × رنگ» مدیریت می‌شود؛ این جدول صرفاً برای ابعاد و دستیار انتخاب سایز است.
        </p>
      )}

      {filledCellsCount === 0 ? (
        <div className="border border-amber-500/40 bg-amber-500/10 text-amber-200 px-3 py-2 text-[11px] leading-relaxed">
          ⚠️ هنوز هیچ بازه عددی (min–max) در جدول سایزبندی این محصول وارد نشده است. بدون وارد کردن حداقل یک بازه برای سایزها، پیشنهاد هوشمند سایز برای این محصول فعال نخواهد شد.
        </div>
      ) : (
        <div className="text-[11px] text-green-400">
          ✓ جدول سایزبندی دارای {filledCellsCount.toLocaleString('fa-IR')} بازه اندازه‌گیری معتبر است و پیشنهاد هوشمند سایز فعال خواهد بود.
        </div>
      )}

      <div className="overflow-x-auto -mx-1 px-1">
        <table className="w-full min-w-[380px] text-xs border-collapse whitespace-nowrap">
          <thead>
            <tr className="text-muted-foreground">
              <th className="text-right p-1.5 border-b border-border">سایز</th>
              {fields.map((f) => (
                <th key={f} className="text-right p-1.5 border-b border-border">
                  {MEASURES[f]?.label || f} (min–max)
                </th>
              ))}
              {!useVariants && <th className="text-right p-1.5 border-b border-border">موجودی</th>}
              <th className="p-1.5 border-b border-border" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, idx) => (
              <tr key={`${r.size}-${idx}`}>
                <td className="p-1.5 font-mono-tech text-nova">{r.size}</td>
                {fields.map((f) => {
                  const v = Array.isArray(r[f]) ? r[f] : ['', ''];
                  return (
                    <td key={f} className="p-1.5">
                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          inputMode="decimal"
                          dir="ltr"
                          value={v[0] ?? ''}
                          onChange={(e) => setRange(idx, f, 0, toAsciiDigits(e.target.value).replace(/[^0-9.]/g, ''))}
                          className="w-14 h-8 bg-card/40 border border-border px-1 text-xs font-mono-tech focus:border-nova outline-none"
                          placeholder="min"
                        />
                        <span className="text-muted-foreground">–</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          dir="ltr"
                          value={v[1] ?? ''}
                          onChange={(e) => setRange(idx, f, 1, toAsciiDigits(e.target.value).replace(/[^0-9.]/g, ''))}
                          className="w-14 h-8 bg-card/40 border border-border px-1 text-xs font-mono-tech focus:border-nova outline-none"
                          placeholder="max"
                        />
                      </div>
                    </td>
                  );
                })}
                {!useVariants && (
                  <td className="p-1.5">
                    <input
                      type="number"
                      min="0"
                      value={r.stock ?? 0}
                      onChange={(e) => setStock(idx, e.target.value)}
                      className="w-14 h-8 bg-card/40 border border-border px-1 text-xs focus:border-nova outline-none"
                    />
                  </td>
                )}
                <td className="p-1.5">
                  <button type="button" onClick={() => removeRow(idx)} className="text-sport text-xs">
                    حذف
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {addingSize ? (
        <div className="flex items-center gap-2">
          <input
            value={newSizeLabel}
            onChange={(e) => setNewSizeLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                confirmAddRow();
              }
            }}
            placeholder="نام سایز (مثلاً XXL)"
            className="h-8 bg-card border border-border px-2 text-xs focus:border-nova outline-none w-36"
            autoFocus
          />
          <button
            type="button"
            onClick={confirmAddRow}
            className="h-8 px-3 bg-nova text-white text-xs font-bold"
          >
            ثبت
          </button>
          <button
            type="button"
            onClick={() => {
              setAddingSize(false);
              setNewSizeLabel('');
            }}
            className="h-8 px-2 border border-border text-xs text-muted-foreground"
          >
            انصراف
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAddingSize(true)}
          className="text-xs text-nova underline underline-offset-4"
        >
          + افزودن سایز
        </button>
      )}
    </div>
  );
}