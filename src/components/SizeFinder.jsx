import { useState, useMemo, useEffect } from 'react';
import { telegramService } from '@/services/telegram';
import { X, ArrowRight, ArrowLeft, Check, Sparkles, AlertTriangle, Ruler, Loader2 } from 'lucide-react';
import {
  MEASURES,
  FIT_OPTIONS,
  NO_SUITABLE_SIZE_MESSAGE,
  parseSizeChart,
  defaultFieldsForCategory,
  recommend,
  isSizeAvailable,
} from '@/lib/sizeEngine';
import { formatMeasurements } from '@/lib/brand';
import { toAsciiDigits } from '@/lib/currency';
import {
  clearSavedMeasurements,
  loadSavedMeasurements,
  saveCustomerMeasurements,
} from '@/lib/customerProfile';

export default function SizeFinder({
  open,
  onClose,
  product,
  selectedColor = null,
  initialMeasurements = null,
  initialFit = 'normal',
  initialSize = null,
  onConfirm,
}) {
  const rawChart = product?.sizeChart || product?.size_chart;
  const chart = useMemo(() => parseSizeChart(rawChart), [rawChart]);
  const hasValidChart = Boolean(chart && chart.hasMeasurements);
  const fields = useMemo(() => {
    if (hasValidChart) {
      return chart?.activeFields?.length ? chart.activeFields : chart?.fields || [];
    }
    return defaultFieldsForCategory(product?.categoryId || product?.category || '', product?.name || '');
  }, [hasValidChart, chart, product?.categoryId, product?.category, product?.name]);

  const [step, setStep] = useState(0); // 0 = measure, 1 = fit, 2 = result
  const [values, setValues] = useState({});
  const [fit, setFit] = useState('normal');
  const [consent, setConsent] = useState(false);
  const [result, setResult] = useState(null);
  const [chosen, setChosen] = useState(null);
  const [requestId, setRequestId] = useState(null);
  const [sending, setSending] = useState(false);
  const [computing, setComputing] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [loadedFromSaved, setLoadedFromSaved] = useState(false);

  useEffect(() => {
    if (!open) return;
    setStep(0);
    const saved = loadSavedMeasurements();
    const hasInitial =
      initialMeasurements &&
      typeof initialMeasurements === 'object' &&
      fields.some((f) => initialMeasurements[f] != null && initialMeasurements[f] !== '');
    const source = hasInitial ? initialMeasurements : saved?.measurements || null;

    if (source && typeof source === 'object') {
      const next = {};
      for (const f of fields) {
        if (source[f] != null && source[f] !== '') {
          next[f] = String(source[f]);
        }
      }
      setValues(next);
      setLoadedFromSaved(!hasInitial && Object.keys(next).length > 0);
    } else {
      setValues({});
      setLoadedFromSaved(false);
    }
    setFit(initialFit || saved?.fit || 'normal');
    setResult(null);
    setChosen(initialSize || null);
    setSending(false);
  }, [open, product?.id]);

  if (!open) return null;

  const rawSizes = Array.isArray(product?.sizes) && product.sizes.length > 0
    ? product.sizes.map((s) => String(s || '').trim()).filter(Boolean)
    : [...new Set((product?.variants || []).map((v) => String(v?.size || '').trim()).filter(Boolean))];

  const inStockProductSizes = rawSizes.filter((s) =>
    isSizeAvailable(product, s, selectedColor || null)
  );

  const allFilled =
    fields.length > 0 &&
    fields.every((f) => {
      const n = Number(values[f]);
      return values[f] != null && values[f] !== '' && Number.isFinite(n) && n >= 10 && n <= 350;
    });

  const cleanMeasurements = () => {
    const out = {};
    for (const f of fields) {
      const n = Number(values[f]);
      if (Number.isFinite(n) && n >= 10 && n <= 350) {
        out[f] = n;
      }
    }
    return out;
  };

  const reset = () => {
    setStep(0);
    setValues({});
    setFit('normal');
    setConsent(false);
    setResult(null);
    setChosen(null);
    setRequestId(null);
    setSending(false);
  };

  const close = () => {
    onClose?.();
    setTimeout(reset, 200);
  };

  const compute = async () => {
    const measObj = cleanMeasurements();
    setRequestId(crypto.randomUUID());

    if (!product?.id) {
      if (hasValidChart) {
        const r = recommend(chart, measObj, fit, product, selectedColor || null);
        setResult({ ...r, source: 'fallback_chart_engine', aiUsed: false, followUpQuestions: [] });
        const firstAvailable = (r.options || []).find((o) => o.available !== false);
        setChosen(r.status === 'none' ? null : firstAvailable?.size || null);
      } else {
        setResult({
          status: 'no_chart',
          source: 'rules',
          aiUsed: false,
          options: [],
          reason: 'جدول اندازه‌گیری عددی برای این محصول تکمیل نشده است.',
          followUpQuestions: [],
        });
        setChosen(null);
      }
      setStep(2);
      return;
    }

    setComputing(true);
    try {
      const resp = await fetch('/api/size/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: product.id,
          color: selectedColor || '',
          fit,
          measurements: measObj,
        }),
      });
      const data = await resp.json().catch(() => null);
      if (resp.ok && data && data.ok) {
        const safeOptions = (Array.isArray(data.options) ? data.options : []).filter((o) =>
          o?.size && isSizeAvailable(product, o.size, selectedColor || null)
        );
        setResult({
          ...data,
          options: safeOptions,
          unavailableMatches: Array.isArray(data.unavailableMatches) ? data.unavailableMatches : [],
          followUpQuestions: Array.isArray(data.followUpQuestions) ? data.followUpQuestions : [],
        });
        if (data.status === 'match' || data.status === 'between') {
          setChosen(safeOptions[0]?.size || null);
        } else {
          // Never auto-select an unsuitable size when status is none / insufficient / no_chart
          setChosen(null);
        }
        setStep(2);
        return;
      }
    } catch {
      /* Fallback transparently to real product chart engine below */
    } finally {
      setComputing(false);
    }

    if (hasValidChart) {
      const r = recommend(chart, measObj, fit, product, selectedColor || null);
      setResult({
        ...r,
        source: 'fallback_chart_engine',
        aiUsed: false,
        reason: `${r.reason || ''} (اتصال به سرویس هوش مصنوعی برقرار نشد؛ از موتور واقعی جدول سایزبندی استفاده شد.)`.trim(),
        followUpQuestions: [],
      });
      const firstAvailable = (r.options || []).find((o) => o.available !== false);
      setChosen(r.status === 'none' ? null : firstAvailable?.size || null);
    } else {
      setResult({
        status: 'no_chart',
        source: 'rules',
        aiUsed: false,
        options: [],
        reason: 'جدول اندازه‌گیری عددی برای این محصول تکمیل نشده است؛ لطفاً سایز خود را از میان سایزهای موجود انتخاب کنید.',
        followUpQuestions: [],
      });
      setChosen(null);
    }
    setStep(2);
  };

  const confirm = async () => {
    const finalSize = chosen || (rawSizes.length === 0 ? 'تک‌سایز' : null);
    if (!finalSize) return;
    if (rawSizes.length > 0 && !isSizeAvailable(product, finalSize, selectedColor || null)) return;
    const measObj = cleanMeasurements();
    if (Object.keys(measObj).length === 0) return;

    // ارسال اختیاری درخواست مشاوره سایز پیش از ثبت سفارش (در صورت رضایت کاربر)
    // توجه: اندازه‌های عددی در هر صورت همراه سفارش اصلی ذخیره و ارسال می‌شوند.
    if (consent && requestId && product?.id) {
      setSending(true);
      try {
        await telegramService.notifySizeRequest({
          eventId: requestId,
          productId: product.id,
          measurements: measObj,
          fit,
          suggestedSize: result?.options?.[0]?.size || null,
          chosenSize: finalSize,
          reason: result?.reason || '',
          consent: true,
        });
      } catch {
        /* خطای تلگرام هرگز انتخاب سایز یا ادامه خرید را متوقف نمی‌کند */
      }
      setSending(false);
    }

    saveCustomerMeasurements(measObj, fit);

    onConfirm?.({
      size: finalSize,
      measurements: measObj,
      fit,
      suggested: result?.options?.[0]?.size || null,
      consent,
    });
    close();
  };

  const summaryText = formatMeasurements(cleanMeasurements());

  return (
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={close} />
      <div className="relative w-full sm:max-w-lg bg-background border border-border max-h-[92dvh] overflow-y-auto animate-slide-up">
        {/* header */}
        <div className="sticky top-0 z-10 bg-background/95 backdrop-blur border-b border-border px-4 sm:px-5 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles size={16} className="text-nova" />
            <span className="font-mono-tech text-xs text-nova tracking-widest">پیشنهاد هوشمند سایز و ثبت اندازه‌ها</span>
          </div>
          <button onClick={close} className="text-ghost w-10 h-10 grid place-items-center" aria-label="بستن">
            <X size={22} />
          </button>
        </div>

        {/* progress */}
        <div className="flex gap-1 px-5 pt-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className={`h-1 flex-1 ${i <= step ? 'bg-nova' : 'bg-border'}`} />
          ))}
        </div>

        <div className="p-5">
          {step === 0 ? (
            <div>
              <h3 className="font-fa-display text-xl mb-1">اندازه‌های عددی خود را وارد کنید *</h3>
              <p className="text-xs text-muted-foreground mb-4 leading-relaxed">
                ثبت دقیق اندازه‌ها (بر حسب سانتی‌متر) پیش از سفارش الزامی است تا علاوه بر پیشنهاد سایز، مدیر فروشگاه پیش از ارسال شماره کارت از تناسب سایز مطمئن شود.
              </p>

              {!hasValidChart && (
                <div className="mb-4 border border-amber-500/50 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200 leading-relaxed space-y-1">
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertTriangle size={14} className="shrink-0" />
                    <span>جدول اندازه‌گیری عددی برای این محصول تکمیل نشده است</span>
                  </div>
                  <p className="text-[11px] text-amber-100/90">
                    هیچ سایزی به‌صورت حدسی پیشنهاد داده نمی‌شود. لطفاً اندازه‌های واقعی خود را وارد کنید و در مرحله بعد سایز مورد نظرتان را از میان سایزهای دارای موجودی انتخاب نمایید.
                  </p>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <button
                  type="button"
                  onClick={() => setShowGuide(!showGuide)}
                  className="text-xs text-nova underline underline-offset-4"
                >
                  {showGuide ? 'بستن راهنمای اندازه‌گیری' : 'راهنمای اندازه‌گیری را ببینم'}
                </button>
                {loadedFromSaved && (
                  <button
                    type="button"
                    onClick={() => {
                      clearSavedMeasurements();
                      setValues({});
                      setLoadedFromSaved(false);
                    }}
                    className="text-[11px] text-muted-foreground hover:text-sport underline underline-offset-4"
                  >
                    پاک کردن اندازه‌های ذخیره‌شده
                  </button>
                )}
              </div>
              {loadedFromSaved && (
                <div className="mb-4 border border-nova/30 bg-nova/5 px-3 py-2 text-[11px] text-ghost">
                  اندازه‌های قبلی شما به‌صورت خودکار بارگذاری شدند؛ در صورت نیاز می‌توانید آن‌ها را ویرایش کنید.
                </div>
              )}
              {showGuide && (
                <div className="mb-4 border border-border bg-card/40 p-3 space-y-2">
                  {fields.map((f) => (
                    <div key={f} className="text-xs">
                      <span className="text-ghost font-bold">{MEASURES[f]?.label || f}: </span>
                      <span className="text-muted-foreground">{MEASURES[f]?.hint || 'با متر خیاطی اندازه بگیرید.'}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-4">
                {fields.map((f) => (
                  <div key={f}>
                    <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">
                      {MEASURES[f]?.label || f} ({MEASURES[f]?.unit || 'cm'}) *
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      dir="ltr"
                      value={values[f] ?? ''}
                      onChange={(e) => {
                        const clean = toAsciiDigits(e.target.value)
                          .replace(/[٬,،]/g, '.')
                          .replace(/[^0-9.]/g, '');
                        setValues({ ...values, [f]: clean });
                      }}
                      placeholder={f === 'leg' || f === 'pantLength' ? 'مثلاً 68' : 'مثلاً 82'}
                      className="w-full mt-1.5 h-12 bg-card/40 border border-border px-3 text-sm font-mono-tech focus:border-nova outline-none"
                    />
                  </div>
                ))}
              </div>

              <button
                type="button"
                disabled={!allFilled}
                onClick={() => setStep(1)}
                className="w-full mt-6 h-14 bg-nova text-white font-bold flex items-center justify-center gap-2 clip-speed hover:scale-[1.02] transition-transform disabled:opacity-30 disabled:cursor-not-allowed"
              >
                ادامه <ArrowLeft size={18} />
              </button>
              {!allFilled && (
                <p className="text-[11px] text-amber-300 mt-2 text-center">
                  لطفاً همهٔ اندازه‌های عددی (بین ۱۰ تا ۳۵۰) را وارد کنید.
                </p>
              )}
            </div>
          ) : step === 1 ? (
            <div>
              <h3 className="font-fa-display text-xl mb-1">چطور دوست دارید بنشیند؟</h3>
              <p className="text-xs text-muted-foreground mb-4">میزان آزادی لباس را انتخاب کنید.</p>
              <div className="space-y-3">
                {FIT_OPTIONS.map((o) => (
                  <button
                    key={o.key}
                    type="button"
                    onClick={() => setFit(o.key)}
                    className={`w-full flex items-center justify-between p-4 border text-right transition-all ${
                      fit === o.key ? 'border-nova bg-nova/10' : 'border-border hover:border-ghost'
                    }`}
                  >
                    <span>
                      <span className="block text-sm font-bold">{o.label}</span>
                      <span className="block text-xs text-muted-foreground mt-0.5">{o.desc}</span>
                    </span>
                    {fit === o.key && <Check size={18} className="text-nova" />}
                  </button>
                ))}
              </div>

              <div className="mt-5 border border-border bg-card/30 p-3 text-[11px] text-muted-foreground leading-relaxed">
                اندازه‌های عددی شما پس از انتخاب سایز، به سبد خرید و سفارش اصلی متصل می‌شود و همراه پیام سفارش برای مدیر فروشگاه ارسال خواهد شد.
              </div>

              <label className="flex items-start gap-2 mt-3 text-[11px] text-muted-foreground leading-relaxed cursor-pointer">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                  className="mt-0.5"
                />
                <span>همچنین یک پیام مشاوره سریع سایز پیش از ثبت سفارش برای فروشگاه ارسال شود (اختیاری).</span>
              </label>

              <div className="flex gap-3 mt-6">
                <button
                  type="button"
                  onClick={() => setStep(0)}
                  className="h-14 px-5 border border-border text-sm hover:border-ghost flex items-center gap-2"
                >
                  <ArrowRight size={16} /> بازگشت
                </button>
                <button
                  type="button"
                  disabled={computing}
                  onClick={compute}
                  className="flex-1 h-14 bg-nova text-white font-bold clip-speed hover:scale-[1.02] transition-transform disabled:opacity-60 flex items-center justify-center gap-2"
                >
                  {computing ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      <span>در حال تحلیل جدول و موجودی…</span>
                    </>
                  ) : hasValidChart ? (
                    'محاسبهٔ هوشمند سایز'
                  ) : (
                    'ادامه و انتخاب سایز'
                  )}
                </button>
              </div>
            </div>
          ) : (
            <div>
              {(!hasValidChart || result?.status === 'no_chart') ? (
                <div className="border border-nova/40 bg-nova/5 p-3.5 mb-4 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs text-nova font-bold">
                    <Ruler size={15} /> اندازه‌های عددی شما ثبت شد
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {result?.reason ||
                      'جدول مقایسه خودکار برای این محصول تکمیل نشده است؛ لطفاً سایز مورد نظر خود را از میان سایزهای موجود زیر انتخاب کنید. اندازه‌های عددی شما برای بررسی دقیق مدیر همراه سفارش ارسال می‌شود.'}
                  </p>
                  {result?.followUpQuestions?.length > 0 && (
                    <ul className="text-[11px] text-ghost/90 space-y-1 pt-1">
                      {result.followUpQuestions.map((q, idx) => (
                        <li key={idx}>• {q}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : result?.status === 'none' ? (
                <div className="text-center py-4 space-y-3">
                  <AlertTriangle size={34} className="text-sport mx-auto" />
                  <h3 className="font-fa-display text-xl">سایز موجود و متناسب یافت نشد</h3>
                  <p className="text-sm text-ghost leading-relaxed bg-sport/10 border border-sport/40 p-3">
                    {result.reason || NO_SUITABLE_SIZE_MESSAGE}
                  </p>
                  {result.unavailableMatches?.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      سایز متناسب ({result.unavailableMatches.map((m) => m.size).join(' / ')}) در حال حاضر ناموجود است.
                    </p>
                  )}
                </div>
              ) : result?.status === 'insufficient' ? (
                <div className="border border-amber-500/40 bg-amber-500/10 p-3.5 mb-4 space-y-2 text-right">
                  <div className="text-xs text-amber-200 font-bold">اطلاعات اندازه‌گیری کافی نیست</div>
                  <p className="text-xs text-ghost/90 leading-relaxed">{result.reason}</p>
                  {result.followUpQuestions?.length > 0 && (
                    <ul className="text-[11px] text-amber-100 space-y-1">
                      {result.followUpQuestions.map((q, idx) => (
                        <li key={idx}>• {q}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <h3 className="font-fa-display text-xl">
                      {result?.status === 'between' ? 'بین دو سایز موجود هستید' : 'سایز پیشنهادی شما'}
                    </h3>
                    <span className="text-[10px] px-2 py-0.5 border border-nova/40 text-nova bg-nova/10">
                      {result?.source === 'gemini_ai' ? 'پیشنهاد هوش مصنوعی' : 'موتور جدول سایزبندی'}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mb-4 leading-relaxed">{result?.reason}</p>

                  <div className="space-y-3">
                    {result?.options?.map((opt) => (
                      <button
                        key={opt.size}
                        type="button"
                        disabled={!opt.available}
                        onClick={() => opt.available && setChosen(opt.size)}
                        className={`w-full p-4 border text-right transition-all ${
                          !opt.available
                            ? 'border-border opacity-40 cursor-not-allowed'
                            : chosen === opt.size
                              ? 'border-nova bg-nova/10'
                              : 'border-border hover:border-ghost'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-display text-3xl text-nova">{opt.size}</span>
                          <span className="font-mono-tech text-xs text-muted-foreground">
                            تطابق {opt.confidence}%
                          </span>
                        </div>
                        <div className="h-1.5 bg-border mt-2 overflow-hidden">
                          <div className="h-full bg-nova" style={{ width: `${opt.confidence}%` }} />
                        </div>
                        {opt.available ? (
                          <div className="text-[11px] text-green-400 mt-2">موجود و قابل سفارش</div>
                        ) : (
                          <div className="text-[11px] text-sport mt-2">این سایز فعلاً موجود نیست</div>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {summaryText && (
                <div className="mt-4 border border-green-500/30 bg-green-500/5 px-3 py-2 text-xs text-green-300 leading-relaxed">
                  📐 اندازه‌های ثبت‌شده: <span className="font-bold text-ghost">{summaryText}</span>
                </div>
              )}

              {/* انتخاب دستی از میان سایزهای واقعاً موجود */}
              {rawSizes.length > 0 && (
                <div className="mt-5 pt-4 border-t border-border">
                  <div className="font-mono-tech text-[10px] text-muted-foreground mb-2">
                    {result?.options?.length ? 'یا انتخاب سایز موجود دیگر:' : 'انتخاب سایز از میان سایزهای موجود:'}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {rawSizes.map((s) => {
                      const available = isSizeAvailable(product, s, selectedColor || null);
                      return (
                        <button
                          key={s}
                          type="button"
                          disabled={!available}
                          onClick={() => available && setChosen(s)}
                          title={!available ? 'این سایز ناموجود است' : undefined}
                          className={`min-w-[44px] h-11 px-3 font-mono-tech text-sm border transition-all ${
                            !available
                              ? 'border-border text-muted-foreground/35 line-through cursor-not-allowed'
                              : chosen === s
                                ? 'border-nova text-nova bg-nova/10'
                                : 'border-border text-muted-foreground hover:border-ghost'
                          }`}
                        >
                          {s}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={(!chosen && rawSizes.length > 0) || sending}
                onClick={confirm}
                className="w-full h-14 mt-6 bg-sport text-white font-bold flex items-center justify-center gap-2 clip-speed hover:scale-[1.02] transition-transform disabled:opacity-30 disabled:cursor-not-allowed"
              >
                {sending
                  ? 'در حال ثبت…'
                  : chosen || rawSizes.length === 0
                    ? `تأیید سایز ${chosen || 'تک‌سایز'} و ثبت اندازه‌ها`
                    : 'سایز موجودی انتخاب نشده است'}
              </button>
              <button
                type="button"
                onClick={() => setStep(0)}
                className="w-full mt-3 text-xs text-muted-foreground hover:text-nova"
              >
                تغییر اندازه‌ها
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}