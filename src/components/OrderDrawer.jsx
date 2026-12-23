import { useState, useEffect, useRef, useMemo } from 'react';
import { X, ShoppingBag, Check, Truck, Clock, Phone, Send, Ruler, FileDown, Loader2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BRAND, formatPrice, formatMeasurements, hasNumericMeasurements, SHIPPING_LABELS } from '@/lib/brand';
import {
  validateIranPostalCode,
  validateCheckoutPhone,
  validateCheckoutAddress,
  toAsciiDigits,
} from '@/lib/currency';
import {
  MEASURES,
  parseSizeChart,
  hasValidSizeChart,
  defaultFieldsForCategory,
  isSizeAvailable,
  isColorAvailable,
  getVariantStock,
  getVariant,
  hasVariants,
} from '@/lib/sizeEngine';
import TelegramIcon from '@/components/ui/TelegramIcon';
import { useStoreSettings } from '@/lib/useStoreSettings';
import { ordersService } from '@/services/orders';
import {
  clearSavedCheckoutProfile,
  loadSavedCheckoutProfile,
  saveCustomerCheckoutProfile,
  saveCustomerMeasurements,
} from '@/lib/customerProfile';
import { downloadOrderInvoicePdf } from '@/lib/invoicePdf';

const FIT_FA = { snug: 'جذب', normal: 'معمولی', loose: 'آزاد' };

export default function OrderDrawer({ open, onClose, product, selectedSize, measurements, fit, initialColor, suggestedSize, onOrderPlaced }) {
  const [form, setForm] = useState({ name: '', phone: '', address: '' });
  const [size, setSize] = useState(selectedSize);
  const [color, setColor] = useState(initialColor || '');
  const [qty, setQty] = useState(1);
  const [submitted, setSubmitted] = useState(false);
  const [orderCode, setOrderCode] = useState(null);
  const [reservationMinutes, setReservationMinutes] = useState(60);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [shippingMethod, setShippingMethod] = useState('post');
  const [postalCode, setPostalCode] = useState('');
  const [finalTotal, setFinalTotal] = useState(null);
  const [telegramDeepLink, setTelegramDeepLink] = useState('');
  const [telegramBotUsername, setTelegramBotUsername] = useState('');
  const [telegramLinkError, setTelegramLinkError] = useState('');
  const [measValues, setMeasValues] = useState({});
  const [editMeas, setEditMeas] = useState(false);
  const [loadedSavedProfile, setLoadedSavedProfile] = useState(false);
  const [invoiceSnapshot, setInvoiceSnapshot] = useState(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const settings = useStoreSettings();

  const clientRef = useRef(ordersService.generateClientRef());

  const ONE_SIZE_SET = new Set(['تک‌سایز', 'تک سایز', 'فری‌سایز', 'فری سایز', 'OS', 'ONE SIZE', 'ONESIZE']);
  const explicitListSizes = Array.isArray(product?.sizes)
    ? product.sizes.map((s) => String(s || '').trim()).filter((s) => s && !ONE_SIZE_SET.has(s.toUpperCase()))
    : [];
  const explicitVariantSizes = Array.isArray(product?.variants)
    ? [...new Set(product.variants.map((v) => String(v?.size || '').trim()).filter((s) => s && !ONE_SIZE_SET.has(s.toUpperCase())))]
    : [];
  const displaySizes = explicitListSizes.length > 0 ? explicitListSizes : explicitVariantSizes;
  const usesVariants = hasVariants(product);
  const needsColor = (product?.colors?.length || 0) > 0;
  const hasSizes = displaySizes.length > 0;
  const requiresMeasurements = hasSizes || hasValidSizeChart(product);

  const parsedChart = useMemo(
    () => parseSizeChart(product?.sizeChart || product?.size_chart),
    [product?.sizeChart, product?.size_chart]
  );
  const measFields = useMemo(() => {
    if (parsedChart?.hasMeasurements) {
      return parsedChart.activeFields?.length ? parsedChart.activeFields : parsedChart.fields || [];
    }
    return defaultFieldsForCategory(product?.categoryId || product?.category || '', product?.name || '');
  }, [parsedChart, product?.categoryId, product?.category, product?.name]);

  useEffect(() => {
    const cleanSelected = String(selectedSize || '').trim();
    if (!hasSizes) {
      setSize('تک‌سایز');
    } else if (cleanSelected && !ONE_SIZE_SET.has(cleanSelected.toUpperCase())) {
      setSize(cleanSelected);
    } else {
      setSize('');
    }
  }, [selectedSize, open, hasSizes]);

  useEffect(() => {
    if (!open) return;
    if (measurements && typeof measurements === 'object') {
      const next = {};
      for (const f of measFields) {
        if (measurements[f] != null && measurements[f] !== '') {
          next[f] = String(measurements[f]);
        }
      }
      setMeasValues(next);
      setEditMeas(false);
    } else {
      setMeasValues({});
      setEditMeas(!hasNumericMeasurements(measurements));
    }
  }, [open, measurements, product?.id]);

  useEffect(() => { setColor(initialColor || ''); }, [initialColor, open]);

  useEffect(() => {
    clientRef.current = ordersService.generateClientRef();
  }, [open, product?.id, size, color, qty, shippingMethod]);

  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [open]);

  useEffect(() => {
    if (open) {
      const saved = loadSavedCheckoutProfile();
      if (saved) {
        setForm({
          name: saved.name || '',
          phone: saved.phone || '',
          address: saved.address || '',
        });
        setPostalCode(saved.postalCode || '');
        if (saved.shippingMethod) setShippingMethod(saved.shippingMethod);
        setLoadedSavedProfile(true);
      } else {
        setLoadedSavedProfile(false);
      }
      return;
    }
    setSubmitted(false);
    setQty(1);
    setOrderCode(null);
    setTelegramDeepLink('');
    setTelegramBotUsername('');
    setTelegramLinkError('');
    setInvoiceSnapshot(null);
    setError('');
  }, [open]);

  const effectiveSize = hasSizes ? size : 'تک‌سایز';
  const comboStock = effectiveSize ? getVariantStock(product, effectiveSize, needsColor ? color : '') : null;

  useEffect(() => {
    if (open && comboStock != null && comboStock > 0 && qty > comboStock) {
      setQty(comboStock);
    }
  }, [open, comboStock, qty]);

  if (!open) return null;

  const unitPrice = product?.salePrice && product.salePrice < product.price ? product.salePrice : (product?.price || 0);
  const total = unitPrice * qty;
  const freeThreshold = Number(settings.free_shipping_threshold) || 0;
  const baseShipping = Number(shippingMethod === 'tipax' ? settings.tipax_cost : settings.post_cost) || 0;
  const shippingCost = freeThreshold > 0 && total >= freeThreshold ? 0 : baseShipping;
  const grandTotal = total + shippingCost;

  const phoneCheck = validateCheckoutPhone(form.phone);
  const addressCheck = validateCheckoutAddress(form.address);
  const postalCheck = validateIranPostalCode(postalCode);
  const cleanedMeasObj = {};
  for (const f of measFields) {
    const n = Number(measValues[f]);
    if (measValues[f] != null && measValues[f] !== '' && Number.isFinite(n) && n >= 10 && n <= 350) {
      cleanedMeasObj[f] = n;
    }
  }
  const formattedMeasurements =
    Object.keys(cleanedMeasObj).length > 0
      ? formatMeasurements(cleanedMeasObj)
      : formatMeasurements(measurements);
  const measReady =
    !requiresMeasurements ||
    (editMeas
      ? measFields.every((f) => cleanedMeasObj[f] != null)
      : hasNumericMeasurements(formattedMeasurements));

  const valid = Boolean(
    form.name.trim() &&
    phoneCheck.ok &&
    addressCheck.ok &&
    postalCheck.ok &&
    effectiveSize &&
    measReady &&
    (!needsColor || color) &&
    (comboStock == null || comboStock > 0)
  );

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    if (hasSizes && (!size || ONE_SIZE_SET.has(String(size).trim().toUpperCase()))) {
      setError('انتخاب سایز قبل از ثبت درخواست سفارش الزامی است.');
      return;
    }
    if (requiresMeasurements && !measReady) {
      setError('تکمیل اندازه‌های عددی (مانند طول پا، دور کمر و ...) قبل از ثبت سفارش الزامی است.');
      setEditMeas(true);
      return;
    }
    if (needsColor && !color) {
      setError('انتخاب رنگ قبل از ثبت سفارش الزامی است.');
      return;
    }
    if (!phoneCheck.ok) {
      setError(phoneCheck.error);
      return;
    }
    if (!addressCheck.ok) {
      setError(addressCheck.error);
      return;
    }
    if (!postalCheck.ok) {
      setError(postalCheck.error);
      return;
    }
    if (!valid) return;

    setSubmitting(true);
    setError('');

    const matchedVariant = usesVariants ? getVariant(product, effectiveSize, needsColor ? color : '') : null;

    try {
      const data = await ordersService.placeOrder({
        clientRef: clientRef.current,
        customer: {
          name: form.name,
          phone: form.phone,
          address: form.address,
          postal_code: postalCheck.value,
        },
        items: [
          {
            productId: product.id,
            variantId: matchedVariant?.variantId || product.defaultVariantId || '',
            size: effectiveSize,
            color: needsColor ? color : '',
            qty,
            suggestedSize: suggestedSize || '',
            fit: fit || '',
            measurements: formattedMeasurements,
          },
        ],
        shippingMethod,
        measurements: formattedMeasurements,
      });

      saveCustomerCheckoutProfile({
        name: form.name,
        phone: form.phone,
        address: form.address,
        postalCode: postalCheck.value,
        shippingMethod,
      });
      if (Object.keys(cleanedMeasObj).length > 0) {
        saveCustomerMeasurements(cleanedMeasObj, fit || 'normal');
      }

      setOrderCode(data.orderCode);
      setFinalTotal(data.total);
      setReservationMinutes(data.reservationMinutes || settings.reservation_minutes || 60);
      setTelegramDeepLink(data.telegramDeepLink || '');
      setTelegramBotUsername(data.telegramBotUsername || '');
      setTelegramLinkError(data.telegramLinkError || '');
      setInvoiceSnapshot({
        orderCode: data.orderCode,
        createdAt: new Date().toISOString(),
        status: 'awaiting_admin_confirmation',
        paymentStatus: 'unpaid',
        customerName: form.name.trim(),
        phone: form.phone.trim(),
        address: form.address.trim(),
        postalCode: postalCheck.value,
        shippingMethod,
        shippingCost: data.shippingCost ?? shippingCost,
        subtotal: total,
        discountAmount: 0,
        total: data.total ?? grandTotal,
        measurements: formattedMeasurements,
        items: [
          {
            id: 'item-1',
            productName: product.name,
            productCode: product.code,
            variantSku: matchedVariant?.sku || product.code,
            size: effectiveSize,
            color: needsColor ? color : '',
            suggestedSize: suggestedSize || '',
            fit: fit || '',
            measurements: formattedMeasurements,
            quantity: qty,
            price: unitPrice,
            lineTotal: unitPrice * qty,
          },
        ],
      });
      setSubmitted(true);
      clientRef.current = ordersService.generateClientRef();
      onOrderPlaced?.();
      window.dispatchEvent(new CustomEvent('nova:stock-changed'));
    } catch (err) {
      setError(err?.message || 'ثبت سفارش ناموفق بود. لطفاً دوباره تلاش کنید.');
    }
    setSubmitting(false);
  };

  const telegramChannelUrl = settings.telegram_channel || BRAND.telegramChannel;

  return (
    <div className="fixed inset-0 z-[80] flex justify-end">
      <div className="absolute inset-0 bg-background/70 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full sm:max-w-md bg-background border-l border-border h-[100dvh] overflow-y-auto animate-slide-up">
        <div className="sticky top-0 bg-background/90 backdrop-blur border-b border-border px-4 sm:px-5 h-14 flex items-center justify-between z-10">
          <span className="text-xs font-bold text-nova tracking-wide">ثبت درخواست سفارش</span>
          <button onClick={onClose} className="text-ghost w-10 h-10 grid place-items-center" aria-label="بستن"><X size={22} /></button>
        </div>

        {submitted ? (
          <div className="p-6 flex flex-col items-center text-center min-h-[60vh] justify-center">
            <div className="w-16 h-16 rounded-full border-2 border-nova grid place-items-center mb-5 animate-glow">
              <Check size={28} className="text-nova" />
            </div>
            <h3 className="font-fa-display text-2xl mb-2">درخواست سفارش شما ثبت شد</h3>
            {orderCode && (
              <div className="mb-3 border border-border bg-card/40 px-4 py-2 font-mono-tech text-sm">
                کد درخواست سفارش: <span className="text-nova font-bold">{orderCode}</span>
              </div>
            )}
            <div className="mb-3 text-xs border border-amber-400/70 text-amber-300 bg-amber-500/10 px-3 py-1.5 font-bold">
              وضعیت فعلی: در انتظار تأیید موجودی توسط مدیر فروشگاه
            </div>
            <div className="mb-3 flex items-start gap-2 text-xs text-muted-foreground border border-border bg-card/30 px-3 py-2 text-right leading-relaxed">
              <Clock size={15} className="text-nova shrink-0 mt-0.5" />
              <span>
                درخواست شما و سایز انتخابی برای مدیریت فروشگاه ارسال شد. پس از بررسی و تأیید موجودی توسط مدیر، شماره کارت و مبلغ نهایی در تلگرام برایتان ارسال می‌شود و موجودی به مدت {reservationMinutes} دقیقه برایتان رزرو خواهد شد.
              </span>
            </div>
            {finalTotal != null && (
              <div className="mb-4 text-sm text-ghost">
                مبلغ برآوردی سفارش: <span className="font-display text-nova">{formatPrice(finalTotal)}</span>
              </div>
            )}
            {telegramDeepLink ? (
              <div className="w-full space-y-2.5 mb-4">
                <a
                  href={telegramDeepLink}
                  target="_blank"
                  rel="noreferrer"
                  className="w-full min-h-14 py-2.5 grid place-items-center bg-nova text-white font-bold gap-2 clip-speed hover:scale-[1.02] transition-transform px-3 text-center"
                >
                  <span className="flex items-center justify-center gap-2 text-xs sm:text-sm leading-snug">
                    <Send size={18} className="shrink-0" /> اتصال به بات تلگرام برای دریافت پیام‌های سفارش و ارسال رسید پرداخت
                  </span>
                </a>
                <p className="text-xs text-ghost bg-nova/10 border border-nova/30 px-3 py-2.5 leading-relaxed">
                  پس از باز شدن تلگرام{telegramBotUsername ? ` (@${telegramBotUsername})` : ''}، روی <strong className="text-nova">Start</strong> بزنید تا درخواست شما به بات متصل شود. به محض تأیید موجودی توسط مدیر، شماره کارت و مبلغ دقیق به‌طور خودکار در همین بات ارسال می‌شود و می‌توانید تصویر رسید واریز را همان‌جا بفرستید. در صورت تمایل به عدم استفاده از تلگرام نیز می‌توانید از صفحه «پیگیری سفارش» نتیجه را دنبال کنید.
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground border border-border bg-card/40 px-3 py-2.5 mb-4 leading-relaxed">
                درخواست سفارش شما با موفقیت ثبت شد و در انتظار تأیید موجودی مدیر است. {telegramLinkError ? 'لینک مستقیم بات تلگرام موقتاً در دسترس نبود؛ ' : ''}سفارش شما کاملاً معتبر است و می‌توانید از صفحه «پیگیری سفارش» یا تماس با پشتیبانی فروشگاه{settings?.phone ? ` (${settings.phone})` : ''} مراحل پرداخت را دنبال کنید.
              </p>
            )}

            <div className="w-full space-y-2">
              {invoiceSnapshot && (
                <button
                  type="button"
                  disabled={downloadingPdf}
                  onClick={async () => {
                    setDownloadingPdf(true);
                    try {
                      await downloadOrderInvoicePdf({
                        order: invoiceSnapshot,
                        settings,
                        includeCustomerPii: true,
                      });
                    } finally {
                      setDownloadingPdf(false);
                    }
                  }}
                  className="w-full h-11 inline-flex items-center justify-center gap-2 border border-nova text-nova text-xs font-bold hover:bg-nova/10 transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  {downloadingPdf ? <Loader2 size={15} className="animate-spin" /> : <FileDown size={15} />}
                  <span>{downloadingPdf ? 'در حال تولید فاکتور PDF...' : 'دانلود فاکتور رسمی خرید (PDF)'}</span>
                </button>
              )}
              <a
                href={`tel:${settings.phone || '09155834117'}`}
                className="w-full h-11 grid place-items-center border border-border text-ghost text-xs font-bold hover:border-nova hover:text-nova transition-colors"
              >
                <span className="flex items-center gap-2">
                  <Phone size={15} /> تماس با فروشگاه (<span className="font-mono-tech" dir="ltr">{settings.phone || '09155834117'}</span>)
                </span>
              </a>
              <a
                href={telegramChannelUrl}
                target="_blank"
                rel="noreferrer"
                className="w-full h-11 grid place-items-center border border-border text-muted-foreground text-xs font-bold hover:border-nova hover:text-nova transition-colors"
              >
                <span className="flex items-center gap-2"><TelegramIcon size={15} /> عضویت در کانال تلگرام ما</span>
              </a>
            </div>
            <Link to={`/track?code=${orderCode || ''}`} onClick={onClose} className="mt-5 inline-flex items-center gap-2 text-sm text-nova hover:underline">
              <Truck size={16} /> پیگیری سفارش
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-4 sm:p-5 pb-10 space-y-5">
            <div className="flex items-center gap-3 border border-border p-3 bg-card/40">
              <div className="font-mono-tech text-xs text-nova shrink-0">{product.code}</div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-bold truncate">{product.name}</div>
                <div className="font-mono-tech text-xs text-nova">{formatPrice(unitPrice)}</div>
              </div>
            </div>

            {hasSizes && (
              <div>
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-muted-foreground">سایز *</label>
                  {!size && <span className="text-[11px] text-amber-300 font-bold">انتخاب الزامی</span>}
                </div>
                <div className="flex flex-wrap gap-2 mt-2">
                  {displaySizes.map((s) => {
                    const out = !isSizeAvailable(product, s, usesVariants && color ? color : null);
                    return (
                      <button type="button" key={s} disabled={out} onClick={() => setSize(s)}
                        title={out ? 'این سایز ناموجود است' : undefined}
                        className={`min-w-[44px] h-11 px-3 font-mono-tech text-sm border transition-all ${
                          out
                            ? 'border-border text-muted-foreground/40 line-through cursor-not-allowed'
                            : size === s
                              ? 'border-nova text-nova bg-nova/10'
                              : 'border-border text-muted-foreground hover:border-ghost'
                        }`}>
                        {s}
                      </button>
                    );
                  })}
                </div>
                {suggestedSize && size === suggestedSize && (
                  <p className="text-[11px] text-green-400 mt-2">این سایز توسط سیستم پیشنهاد شده است.</p>
                )}
              </div>
            )}

            {product.colors?.length > 0 && (
              <div>
                <label className="text-xs font-bold text-muted-foreground">رنگ</label>
                <div className="flex flex-wrap gap-2 mt-2">
                  {product.colors.map((c) => {
                    const out = !isColorAvailable(product, c, usesVariants ? effectiveSize : null);
                    return (
                      <button
                        type="button"
                        key={c}
                        disabled={out}
                        onClick={() => {
                          setColor(c);
                          if (hasSizes && size && usesVariants && !isSizeAvailable(product, size, c)) {
                            setSize('');
                          }
                        }}
                        className={`h-11 px-4 text-sm border transition-all ${
                          out
                            ? 'border-border text-muted-foreground/40 line-through cursor-not-allowed'
                            : color === c
                              ? 'border-nova text-nova bg-nova/10'
                              : 'border-border text-muted-foreground hover:border-ghost'
                        }`}>
                        {c}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <label className="text-xs font-bold text-muted-foreground">تعداد</label>
              <div className="flex items-center gap-3 mt-2">
                <button type="button" onClick={() => setQty(Math.max(1, qty - 1))}
                  className="w-11 h-11 border border-border font-mono-tech hover:border-nova">−</button>
                <span className="font-mono-tech text-lg w-8 text-center">{qty}</span>
                <button
                  type="button"
                  disabled={comboStock != null && comboStock > 0 && qty >= comboStock}
                  onClick={() => setQty(qty + 1)}
                  className="w-11 h-11 border border-border font-mono-tech hover:border-nova disabled:opacity-30"
                >
                  +
                </button>
                {comboStock != null && effectiveSize && (!needsColor || color) && (
                  <span className="text-[11px] text-muted-foreground">موجودی: {comboStock} عدد</span>
                )}
              </div>
            </div>

            {(requiresMeasurements || formattedMeasurements) && (
              <div className="border border-nova/40 bg-nova/5 p-3 text-xs space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-nova flex items-center gap-1.5">
                    <Ruler size={13} /> اندازه‌های عددی مشتری {requiresMeasurements ? '*' : ''}
                  </span>
                  {hasNumericMeasurements(formattedMeasurements) && (
                    <button
                      type="button"
                      onClick={() => setEditMeas((v) => !v)}
                      className="text-[11px] text-nova underline underline-offset-4"
                    >
                      {editMeas ? 'بستن ویرایش' : 'ویرایش اندازه‌ها'}
                    </button>
                  )}
                </div>

                {hasNumericMeasurements(formattedMeasurements) && !editMeas ? (
                  <>
                    <p className="text-ghost leading-relaxed font-bold">{formattedMeasurements}</p>
                    <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
                      {suggestedSize && (
                        <span>سایز پیشنهادی: <strong className="text-nova font-mono-tech">{suggestedSize}</strong></span>
                      )}
                      {fit && (
                        <span>فیت انتخابی: <strong className="text-ghost">{FIT_FA[fit] || fit}</strong></span>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="space-y-2.5">
                    <p className="text-[11px] text-amber-300 leading-relaxed">
                      ثبت اندازه‌های عددی برای بررسی دقیق موجودی سایز در انبار و ارسال در پیام سفارش الزامی است:
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      {measFields.map((f) => (
                        <div key={f}>
                          <label className="text-[10px] text-muted-foreground block mb-1">
                            {MEASURES[f]?.label || f} ({MEASURES[f]?.unit || 'cm'}) *
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            dir="ltr"
                            value={measValues[f] ?? ''}
                            onChange={(e) => {
                              const clean = toAsciiDigits(e.target.value)
                                .replace(/[٬,،]/g, '.')
                                .replace(/[^0-9.]/g, '');
                              setMeasValues((prev) => ({ ...prev, [f]: clean }));
                            }}
                            placeholder={f === 'leg' || f === 'pantLength' ? 'مثلاً 68' : 'مثلاً 82'}
                            className="w-full h-10 bg-card/60 border border-border px-2.5 text-xs font-mono-tech focus:border-nova outline-none"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {loadedSavedProfile && (
              <div className="flex items-center justify-between gap-2 border border-nova/30 bg-nova/5 px-3 py-2 text-[11px]">
                <span className="text-ghost">مشخصات ارسال قبلی شما خودکار پر شد</span>
                <button
                  type="button"
                  onClick={() => {
                    clearSavedCheckoutProfile();
                    setForm({ name: '', phone: '', address: '' });
                    setPostalCode('');
                    setLoadedSavedProfile(false);
                  }}
                  className="text-muted-foreground hover:text-sport underline underline-offset-4 whitespace-nowrap"
                >
                  پاک کردن مشخصات
                </button>
              </div>
            )}

            <Field label="نام و نام خانوادگی *" value={form.name}
              onChange={(v) => setForm({ ...form, name: v })} placeholder="مثلاً: علی رضایی" />
            <div>
              <Field label="شماره تماس *" value={form.phone} type="tel"
                onChange={(v) => setForm({ ...form, phone: v })} placeholder="09xxxxxxxxx" />
              {form.phone.trim().length > 0 && !phoneCheck.ok && (
                <p className="text-[11px] text-sport mt-1">{phoneCheck.error}</p>
              )}
            </div>
            <div>
              <Field label="آدرس کامل *" value={form.address} textarea
                onChange={(v) => setForm({ ...form, address: v })} placeholder="استان، شهر، خیابان، پلاک" />
              {form.address.trim().length > 0 && !addressCheck.ok && (
                <p className="text-[11px] text-sport mt-1">{addressCheck.error}</p>
              )}
            </div>
            <div>
              <Field label="کد پستی ۱۰ رقمی *" value={postalCode} type="tel"
                onChange={setPostalCode} placeholder="مثلاً 9187654321" />
              {postalCode.trim().length > 0 && !postalCheck.ok ? (
                <p className="text-[11px] text-sport mt-1">{postalCheck.error}</p>
              ) : postalCheck.ok ? (
                <p className="text-[11px] text-green-400 mt-1 font-mono-tech" dir="ltr">✓ {postalCheck.value}</p>
              ) : (
                <p className="text-[11px] text-muted-foreground mt-1">وارد کردن کد پستی ۱۰ رقمی بدون خط تیره برای ارسال الزامی است.</p>
              )}
            </div>

            <div>
              <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">روش ارسال</label>
              <div className="grid grid-cols-2 gap-2 mt-2">
                {['post', 'tipax'].map((m) => (
                  <button type="button" key={m} onClick={() => setShippingMethod(m)}
                    className={`h-11 px-2 text-xs border transition-colors ${shippingMethod === m ? 'border-nova text-nova bg-nova/10' : 'border-border text-muted-foreground hover:border-ghost'}`}>
                    {SHIPPING_LABELS[m]}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-muted-foreground mt-2 leading-relaxed">
                {settings.shipping_note}
              </p>
            </div>

            <div className="border border-border bg-card/50 p-3.5 space-y-2 text-xs">
              <div className="font-fa-display text-[11px] text-nova border-b border-border pb-2">
                خلاصه سفارش پیش از ثبت نهایی
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground shrink-0">محصول</span>
                <span className="text-ghost font-bold truncate">{product.name}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">سایز / رنگ / تعداد</span>
                <span className="text-ghost">
                  {hasSizes ? (size || 'انتخاب نشده') : 'تک‌سایز'}
                  {color ? ` · ${color}` : ''}
                  {` · ${qty} عدد`}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">قیمت واحد</span>
                <span className="font-mono-tech text-ghost">{formatPrice(unitPrice)}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">جمع کالاها</span>
                <span className="font-mono-tech text-ghost">{formatPrice(total)}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">هزینه ارسال ({SHIPPING_LABELS[shippingMethod]})</span>
                <span className="font-mono-tech text-ghost text-left">
                  {shippingCost > 0
                    ? formatPrice(shippingCost)
                    : freeThreshold > 0 && total >= freeThreshold
                      ? 'رایگان'
                      : 'بر عهده مشتری (پس از تأیید)'}
                </span>
              </div>
              <div className="flex justify-between items-center border-t border-border pt-2.5 mt-1">
                <span className="font-mono-tech text-[11px] text-muted-foreground">مبلغ نهایی (برآورد)</span>
                <span className="font-display text-xl text-nova">{formatPrice(grandTotal)}</span>
              </div>
            </div>

            <button type="submit" disabled={!valid || submitting}
              className="w-full h-14 grid place-items-center bg-sport text-white font-bold gap-2 clip-speed hover:scale-[1.02] transition-transform disabled:opacity-30 disabled:cursor-not-allowed">
              <span className="flex items-center gap-2 text-xs sm:text-sm">
                <ShoppingBag size={19} /> {submitting ? 'در حال ثبت درخواست سفارش…' : 'ثبت درخواست سفارش (نیازمند تأیید موجودی)'}
              </span>
            </button>
            {error && <p className="text-[11px] text-sport text-center leading-relaxed font-bold">{error}</p>}
            {hasSizes && !size && (
              <p className="text-[11px] text-amber-300 text-center font-bold">
                ابتدا سایز مورد نظر خود را انتخاب کنید (ثبت سفارش بدون انتخاب سایز ممکن نیست).
              </p>
            )}
            <p className="text-[11px] text-muted-foreground text-center leading-relaxed">
              پس از تأیید موجودی توسط مدیر فروشگاه، شماره کارت در ربات تلگرام ارسال می‌شود و پرداخت پس از بارگذاری رسید به‌صورت دستی تأیید می‌گردد. با ثبت سفارش،{' '}
              <Link to="/policies" onClick={onClose} className="text-nova hover:underline">قوانین خرید و مرجوعی</Link>
              {' '}و{' '}
              <Link to="/privacy" onClick={onClose} className="text-nova hover:underline">حریم خصوصی</Link>
              {' '}را می‌پذیرید.
            </p>
          </form>
        )}
      </div>
    </div>
  );
}

function Field({ label, value, onChange, placeholder = '', type = 'text', textarea = false }) {
  return (
    <div>
      <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">{label}</label>
      {textarea ? (
        <textarea value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} rows={2}
          className="w-full mt-2 bg-card/40 border border-border px-3 py-2.5 text-sm focus:border-nova focus:outline-none resize-none" />
      ) : (
        <input type={type} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
          className="w-full mt-2 h-12 bg-card/40 border border-border px-3 text-sm focus:border-nova focus:outline-none" />
      )}
    </div>
  );
}