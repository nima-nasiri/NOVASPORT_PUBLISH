import { useState, useEffect, useRef } from 'react';
import { X, ShoppingBag, Check, Trash2, Truck, Minus, Plus, Clock, Phone, Send, Ruler, FileDown, Loader2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useCart } from '@/lib/CartContext';
import { BRAND, formatPrice, formatMeasurements, hasNumericMeasurements, SHIPPING_LABELS } from '@/lib/brand';
import {
  validateIranPostalCode,
  validateCheckoutPhone,
  validateCheckoutAddress,
  toAsciiDigits,
} from '@/lib/currency';
import { MEASURES, defaultFieldsForCategory } from '@/lib/sizeEngine';
import { Image } from '@/components/ui/image';
import TelegramIcon from '@/components/ui/TelegramIcon';
import { useStoreSettings } from '@/lib/useStoreSettings';
import { discountsService } from '@/services/discounts';
import { ordersService, MAX_ORDER_DISTINCT_ITEMS } from '@/services/orders';
import {
  clearSavedCheckoutProfile,
  loadSavedCheckoutProfile,
  loadSavedMeasurements,
  saveCustomerCheckoutProfile,
} from '@/lib/customerProfile';
import { downloadOrderInvoicePdf } from '@/lib/invoicePdf';

const FIT_FA = { snug: 'جذب', normal: 'معمولی', loose: 'آزاد' };
const ONE_SIZE_SET = new Set(['تک‌سایز', 'تک سایز', 'فری‌سایز', 'فری سایز', 'OS', 'ONE SIZE', 'ONESIZE']);

function isSizedCartItem(it) {
  const s = String(it?.size || '').trim();
  return Boolean(s && !ONE_SIZE_SET.has(s.toUpperCase()));
}

function buildAggregatedMeasurements(items) {
  const parts = [];
  for (const it of items) {
    const mStr = typeof it.measurements === 'string' ? it.measurements.trim() : formatMeasurements(it.measurements);
    if (!mStr) continue;
    const prefix = items.length > 1 ? `${it.name} (${it.size || '—'}): ` : '';
    const line = `${prefix}${mStr}`;
    if (!parts.includes(line)) parts.push(line);
  }
  return parts.join(' | ').slice(0, 1000);
}

export default function CartDrawer() {
  const {
    items,
    open,
    setOpen,
    setQty,
    removeItem,
    updateItemMeasurements,
    clear,
    total,
    count,
    syncing,
    syncNotices,
    clearSyncNotices,
  } = useCart();
  const [form, setForm] = useState({ name: '', phone: '', address: '' });
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(null);
  const [error, setError] = useState('');
  const [draftMeas, setDraftMeas] = useState({});
  const settings = useStoreSettings();
  const [shippingMethod, setShippingMethod] = useState('post');
  const [postalCode, setPostalCode] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [discount, setDiscount] = useState(null);
  const [codeMsg, setCodeMsg] = useState('');
  const [checkingCode, setCheckingCode] = useState(false);
  const [loadedSavedProfile, setLoadedSavedProfile] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  // Stable idempotency key per cart signature (prevents duplicate orders on double-click/retry)
  const clientRef = useRef(ordersService.generateClientRef());
  const cartSignature = items.map((i) => `${i.key}:${i.qty}`).join('|');

  useEffect(() => {
    clientRef.current = ordersService.generateClientRef();
  }, [cartSignature, shippingMethod, discount?.code]);

  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [open]);

  useEffect(() => {
    if (open) {
      const saved = loadSavedCheckoutProfile();
      if (saved) {
        setForm((prev) => ({
          name: prev.name || saved.name || '',
          phone: prev.phone || saved.phone || '',
          address: prev.address || saved.address || '',
        }));
        setPostalCode((prev) => prev || saved.postalCode || '');
        setShippingMethod((prev) => prev || saved.shippingMethod || 'post');
        setLoadedSavedProfile(true);
      } else {
        setLoadedSavedProfile(false);
      }
      const savedMeas = loadSavedMeasurements()?.measurements;
      if (savedMeas) {
        setDraftMeas((prev) => {
          const next = { ...prev };
          for (const it of items) {
            if (isSizedCartItem(it) && !hasNumericMeasurements(it.measurements) && !next[it.key]) {
              const fields = defaultFieldsForCategory(it.categoryId || '', it.name || '');
              const pre = {};
              for (const f of fields) {
                if (savedMeas[f] != null) pre[f] = String(savedMeas[f]);
              }
              if (Object.keys(pre).length > 0) next[it.key] = pre;
            }
          }
          return next;
        });
      }
      return;
    }
    setDone(null);
    setError('');
  }, [open]);

  useEffect(() => {
    if (discount && discount.minTotal > 0 && total < discount.minTotal) {
      setDiscount(null);
      setCodeMsg(
        `مبلغ سبد خرید کمتر از حداقل مجاز (${formatPrice(discount.minTotal)}) شد و کد تخفیف ${discount.code} برداشته شد.`
      );
    }
  }, [total, discount]);

  if (!open) return null;

  const tooManyRows = items.length > MAX_ORDER_DISTINCT_ITEMS;
  const missingSizeItems = items.filter((it) => !String(it.size || '').trim());
  const outOfStockItems = items.filter(
    (it) => it.maxStock !== null && it.maxStock !== undefined && Number(it.maxStock) <= 0
  );
  const missingMeasurementItems = items.filter(
    (it) => isSizedCartItem(it) && !hasNumericMeasurements(it.measurements)
  );
  const phoneCheck = validateCheckoutPhone(form.phone);
  const addressCheck = validateCheckoutAddress(form.address);
  const postalCheck = validateIranPostalCode(postalCode);
  const valid =
    Boolean(form.name.trim() && phoneCheck.ok && addressCheck.ok && postalCheck.ok) &&
    items.length > 0 &&
    !syncing &&
    outOfStockItems.length === 0 &&
    missingSizeItems.length === 0 &&
    missingMeasurementItems.length === 0 &&
    !tooManyRows;

  const discountAmount = discount ? Math.round((total * discount.percent) / 100) : 0;
  const payable = Math.max(0, total - discountAmount);
  const freeThreshold = Number(settings.free_shipping_threshold) || 0;
  const baseShipping = Number(shippingMethod === 'tipax' ? settings.tipax_cost : settings.post_cost) || 0;
  const shippingCost = freeThreshold > 0 && total >= freeThreshold ? 0 : baseShipping;
  const grandTotal = payable + shippingCost;

  const applyCode = async () => {
    const c = codeInput.trim().toUpperCase();
    if (!c || checkingCode) return;
    setCheckingCode(true);
    setCodeMsg('');
    try {
      const data = await discountsService.validateDiscountCode(c, total);
      if (data.ok) {
        setDiscount({ code: data.code, percent: data.percent, minTotal: Number(data.minTotal || 0) });
        setCodeMsg(data.message || 'کد تخفیف اعمال شد.');
      } else {
        setDiscount(null);
        setCodeMsg(data.message || 'این کد معتبر نیست.');
      }
    } catch {
      setDiscount(null);
      setCodeMsg('خطا در بررسی کد تخفیف.');
    }
    setCheckingCode(false);
  };

  const submit = async (e) => {
    e.preventDefault();
    if (submitting || syncing) return;
    if (outOfStockItems.length > 0) {
      setError('یکی از کالاهای سبد خرید ناموجود شده است. لطفاً آن را حذف کنید.');
      return;
    }
    if (missingSizeItems.length > 0) {
      setError('برای همه محصولات سبد خرید انتخاب سایز معتبر الزامی است.');
      return;
    }
    if (missingMeasurementItems.length > 0) {
      setError('ثبت اندازه‌های عددی (مانند طول پا، دور کمر و ...) برای تمام اقلام سایزدار سبد خرید الزامی است.');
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
    const snapshot = items;
    const aggregatedMeasurements = buildAggregatedMeasurements(snapshot);

    try {
      const data = await ordersService.placeOrder({
        clientRef: clientRef.current,
        customer: {
          name: form.name,
          phone: form.phone,
          address: form.address,
          postal_code: postalCheck.value,
        },
        items: snapshot.map((i) => ({
          productId: i.product_id,
          variantId: i.variantId || '',
          size: i.size,
          color: i.color,
          qty: i.qty,
          suggestedSize: i.suggestedSize || '',
          fit: i.fit || '',
          measurements:
            typeof i.measurements === 'string'
              ? i.measurements.trim().slice(0, 400)
              : formatMeasurements(i.measurements).slice(0, 400),
        })),
        discountCode: discount?.code || '',
        shippingMethod,
        measurements: aggregatedMeasurements,
      });

      saveCustomerCheckoutProfile({
        name: form.name,
        phone: form.phone,
        address: form.address,
        postalCode: postalCheck.value,
        shippingMethod,
      });

      const code = data.orderCode;
      const telegramChannelUrl = settings.telegram_channel || BRAND.telegramChannel;

      clear();
      clientRef.current = ordersService.generateClientRef();
      setDiscount(null);
      setCodeInput('');
      setCodeMsg('');
      setDone({
        code,
        telegramChannelUrl,
        total: data.total,
        shippingCost: data.shippingCost,
        reservationMinutes: data.reservationMinutes || settings.reservation_minutes || 60,
        telegramDeepLink: data.telegramDeepLink || '',
        telegramBotUsername: data.telegramBotUsername || '',
        telegramLinkError: data.telegramLinkError || '',
        invoiceOrder: {
          orderCode: code,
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
          discountCode: discount?.code || '',
          discountAmount,
          total: data.total ?? grandTotal,
          measurements: aggregatedMeasurements,
          items: snapshot.map((i, idx) => ({
            id: i.key || `item-${idx}`,
            productName: i.name,
            productCode: i.code,
            variantSku: i.variantSku || i.code,
            size: i.size,
            color: i.color || '',
            suggestedSize: i.suggestedSize || '',
            fit: i.fit || '',
            measurements:
              typeof i.measurements === 'string'
                ? i.measurements.trim()
                : formatMeasurements(i.measurements),
            quantity: i.qty,
            price: i.price,
            lineTotal: i.price * i.qty,
          })),
        },
      });
      window.dispatchEvent(new CustomEvent('nova:stock-changed'));
    } catch (err) {
      setError(err?.message || 'ثبت سفارش ناموفق بود. لطفاً دوباره تلاش کنید.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex justify-end">
      <div className="absolute inset-0 bg-background/70 backdrop-blur-sm" onClick={() => setOpen(false)} />
      <div className="relative w-full sm:max-w-md bg-background border-l border-border h-[100dvh] overflow-y-auto animate-slide-up">
        <div className="sticky top-0 bg-background/90 backdrop-blur border-b border-border px-4 sm:px-5 h-14 flex items-center justify-between z-10">
          <span className="text-xs font-bold text-nova tracking-wide tabular-nums">سبد خرید ({count.toLocaleString('fa-IR')})</span>
          <button onClick={() => setOpen(false)} className="text-ghost w-10 h-10 grid place-items-center" aria-label="بستن"><X size={22} /></button>
        </div>

        {done ? (
          <div className="p-6 flex flex-col items-center text-center min-h-[60vh] justify-center">
            <div className="w-16 h-16 rounded-full border-2 border-nova grid place-items-center mb-5 animate-glow">
              <Check size={28} className="text-nova" />
            </div>
            <h3 className="font-fa-display text-2xl mb-2">درخواست سفارش شما ثبت شد</h3>
            <div className="mb-3 border border-border bg-card/40 px-4 py-2 font-mono-tech text-sm">
              کد درخواست سفارش: <span className="text-nova font-bold">{done.code}</span>
            </div>
            <div className="mb-3 text-xs border border-amber-400/70 text-amber-300 bg-amber-500/10 px-3 py-1.5 font-bold">
              وضعیت فعلی: در انتظار تأیید موجودی توسط مدیر فروشگاه
            </div>
            <div className="mb-4 flex items-start gap-2 text-xs text-muted-foreground border border-border bg-card/30 px-3 py-2 text-right leading-relaxed">
              <Clock size={15} className="text-nova shrink-0 mt-0.5" />
              <span>
                درخواست شما همراه با سایز کالاها برای مدیر فروشگاه ارسال شد. شماره کارت و جزئیات واریز تنها پس از تأیید موجودی توسط مدیر در تلگرام ارسال می‌شود و از آن لحظه موجودی به مدت {done.reservationMinutes} دقیقه برایتان رزرو خواهد شد.
              </span>
            </div>
            {done.total != null && (
              <div className="mb-4 text-sm text-ghost">
                مبلغ برآوردی سفارش: <span className="font-display text-nova">{formatPrice(done.total)}</span>
              </div>
            )}

            {done.telegramDeepLink ? (
              <div className="w-full space-y-2.5 mb-4">
                <a
                  href={done.telegramDeepLink}
                  target="_blank"
                  rel="noreferrer"
                  className="w-full min-h-14 py-2.5 grid place-items-center bg-nova text-white font-bold clip-speed hover:scale-[1.02] transition-transform px-3 text-center"
                >
                  <span className="flex items-center justify-center gap-2 text-xs sm:text-sm leading-snug">
                    <Send size={18} className="shrink-0" /> اتصال به بات تلگرام برای دریافت پیام‌های سفارش و ارسال رسید پرداخت
                  </span>
                </a>
                <p className="text-xs text-ghost bg-nova/10 border border-nova/30 px-3 py-2.5 leading-relaxed">
                  پس از باز شدن تلگرام{done.telegramBotUsername ? ` (@${done.telegramBotUsername})` : ''}، روی <strong className="text-nova">Start</strong> بزنید تا درخواست شما متصل شود. به محض تأیید موجودی توسط مدیر، شماره کارت و مبلغ دقیق به‌طور خودکار برایتان ارسال می‌شود و تصویر رسید را همان‌جا بفرستید. در صورت تمایل به عدم استفاده از تلگرام نیز می‌توانید وضعیت سفارش را از صفحه «پیگیری سفارش» دنبال کنید.
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground border border-border bg-card/40 px-3 py-2.5 mb-4 leading-relaxed">
                درخواست سفارش شما ثبت شد و در انتظار تأیید موجودی مدیر است. {done.telegramLinkError ? 'لینک مستقیم بات تلگرام موقتاً در دسترس نبود؛ ' : ''}سفارش شما کاملاً معتبر است و می‌توانید از صفحه «پیگیری سفارش» یا تماس با پشتیبانی فروشگاه{settings?.phone ? ` (${settings.phone})` : ''} مراحل پرداخت را دنبال کنید.
              </p>
            )}

            <div className="w-full space-y-2">
              {done.invoiceOrder && (
                <button
                  type="button"
                  disabled={downloadingPdf}
                  onClick={async () => {
                    setDownloadingPdf(true);
                    try {
                      await downloadOrderInvoicePdf({
                        order: done.invoiceOrder,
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
                href={done.telegramChannelUrl || settings.telegram_channel || BRAND.telegramChannel}
                target="_blank"
                rel="noreferrer"
                className="w-full h-11 grid place-items-center border border-border text-muted-foreground text-xs font-bold hover:border-nova hover:text-nova transition-colors"
              >
                <span className="flex items-center gap-2"><TelegramIcon size={15} /> عضویت در کانال تلگرام ما</span>
              </a>
            </div>
            <Link
              to={`/track?code=${done.code}`}
              onClick={() => setOpen(false)}
              className="mt-5 inline-flex items-center gap-2 text-sm text-nova hover:underline"
            >
              <Truck size={16} /> پیگیری سفارش
            </Link>
          </div>
        ) : items.length === 0 ? (
          <div className="p-6 flex flex-col items-center text-center min-h-[50vh] justify-center">
            <ShoppingBag size={40} className="text-muted-foreground mb-4" />
            <p className="text-sm text-muted-foreground mb-5">سبد خرید شما خالی است.</p>
            <button onClick={() => setOpen(false)} className="h-12 px-6 border border-nova text-nova font-bold hover:bg-nova/10 transition-colors">
              مشاهده محصولات
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="p-4 sm:p-5 pb-10 space-y-5">
            {syncing && (
              <div className="flex items-center gap-2 border border-nova/40 bg-nova/5 px-3 py-2 text-xs text-nova">
                <Loader2 size={14} className="animate-spin shrink-0" />
                <span>در حال همگام‌سازی قیمت و موجودی زنده با فروشگاه...</span>
              </div>
            )}
            {syncNotices?.length > 0 && (
              <div className="border border-amber-500/60 bg-amber-500/10 p-3 text-xs text-amber-200 leading-relaxed space-y-1">
                <div className="flex items-center justify-between gap-2 font-bold">
                  <span>به‌روزرسانی سبد خرید</span>
                  <button
                    type="button"
                    onClick={clearSyncNotices}
                    className="text-[10px] underline hover:text-ghost"
                  >
                    بستن
                  </button>
                </div>
                {syncNotices.map((n, idx) => (
                  <div key={idx}>• {n}</div>
                ))}
              </div>
            )}
            {outOfStockItems.length > 0 && (
              <div className="border border-sport/60 bg-sport/10 p-3 text-xs text-sport leading-relaxed">
                موجودی یکی از کالاهای سبد خرید به پایان رسیده است. لطفاً پیش از ثبت سفارش آن را حذف کنید.
              </div>
            )}
            {tooManyRows && (
              <div className="border border-sport/60 bg-sport/10 p-3 text-xs text-sport leading-relaxed">
                در هر سفارش حداکثر {MAX_ORDER_DISTINCT_ITEMS} ردیف کالای متفاوت قابل ثبت است. لطفاً یکی از ردیف‌ها را حذف کرده یا در دو سفارش جداگانه ثبت کنید.
              </div>
            )}
            {missingSizeItems.length > 0 && (
              <div className="border border-sport/60 bg-sport/10 p-3 text-xs text-sport leading-relaxed">
                یکی از کالاهای سبد خرید فاقد سایز معتبر است. لطفاً آن را حذف کرده و دوباره از صفحه محصول با سایز انتخابی اضافه کنید.
              </div>
            )}

            {missingMeasurementItems.length > 0 && (
              <div className="border border-amber-500/60 bg-amber-500/10 p-3 text-xs text-amber-200 leading-relaxed">
                ثبت اندازه‌های عددی برای تمام کالاهای سایزدار الزامی است. لطفاً اندازه‌های عددی کالاهای مشخص‌شده زیر را ثبت و ذخیره کنید.
              </div>
            )}

            <div className="space-y-3">
              {items.map((it) => {
                const measStr = typeof it.measurements === 'string' ? it.measurements.trim() : formatMeasurements(it.measurements);
                const needsMeas = isSizedCartItem(it) && !hasNumericMeasurements(it.measurements);
                const itemFields = defaultFieldsForCategory(it.categoryId || '', it.name || '');
                const curDraft = draftMeas[it.key] || {};
                const draftReady = itemFields.every((f) => {
                  const n = Number(curDraft[f]);
                  return curDraft[f] != null && curDraft[f] !== '' && Number.isFinite(n) && n >= 10 && n <= 350;
                });

                return (
                  <div key={it.key} className="flex gap-3 border border-border p-3 bg-card/40">
                    <div className="w-16 h-20 bg-secondary shrink-0 overflow-hidden">
                      <Image src={it.image} alt={it.name} className="w-full h-full" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-bold truncate">{it.name}</div>
                      <div className="font-mono-tech text-[10px] text-muted-foreground mt-0.5">
                        {it.variantSku || it.code} • سایز {it.size || 'انتخاب نشده'}{it.color ? ` • ${it.color}` : ''}
                      </div>
                      {(it.suggestedSize || it.fit || measStr) && (
                        <div className="text-[10px] text-nova/90 bg-nova/5 border border-nova/25 px-2 py-1 mt-1.5 space-y-0.5">
                          {(it.suggestedSize || it.fit) && (
                            <div>
                              {it.suggestedSize ? `پیشنهاد سیستم: ${it.suggestedSize}` : ''}
                              {it.suggestedSize && it.fit ? ' · ' : ''}
                              {it.fit ? `فیت: ${FIT_FA[it.fit] || it.fit}` : ''}
                            </div>
                          )}
                          {measStr && <div className="text-ghost leading-relaxed">{measStr}</div>}
                        </div>
                      )}
                      {needsMeas && (
                        <div className="mt-2 border border-amber-500/40 bg-amber-500/10 p-2 space-y-2">
                          <div className="text-[10px] text-amber-200 font-bold flex items-center gap-1">
                            <Ruler size={12} /> ثبت اندازه‌های عددی الزامی است:
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {itemFields.map((f) => (
                              <input
                                key={f}
                                type="text"
                                inputMode="decimal"
                                dir="ltr"
                                value={curDraft[f] ?? ''}
                                onChange={(e) => {
                                  const clean = toAsciiDigits(e.target.value)
                                    .replace(/[٬,،]/g, '.')
                                    .replace(/[^0-9.]/g, '');
                                  setDraftMeas((prev) => ({
                                    ...prev,
                                    [it.key]: { ...(prev[it.key] || {}), [f]: clean },
                                  }));
                                }}
                                placeholder={`${MEASURES[f]?.label || f} (cm)`}
                                className="h-8 bg-background/80 border border-border px-2 text-[11px] font-mono-tech focus:border-nova outline-none"
                              />
                            ))}
                          </div>
                          <button
                            type="button"
                            disabled={!draftReady}
                            onClick={() => {
                              const cleaned = {};
                              for (const f of itemFields) cleaned[f] = Number(curDraft[f]);
                              updateItemMeasurements(it.key, { measurements: cleaned });
                            }}
                            className="w-full h-8 bg-nova text-white text-[11px] font-bold disabled:opacity-30"
                          >
                            ثبت اندازه‌های این کالا
                          </button>
                        </div>
                      )}
                      {it.maxStock != null && (
                        <div className="text-[10px] text-muted-foreground mt-0.5">
                          موجودی این ترکیب: {it.maxStock} عدد
                        </div>
                      )}
                      <div className="flex flex-wrap items-center justify-between gap-2 mt-2">
                        <div className="flex items-center gap-1">
                          <button type="button" onClick={() => setQty(it.key, it.qty - 1)}
                            className="w-9 h-9 border border-border grid place-items-center hover:border-nova" aria-label="کاهش">
                            <Minus size={14} />
                          </button>
                          <span className="font-mono-tech text-sm w-7 text-center">{it.qty}</span>
                          <button
                            type="button"
                            disabled={it.maxStock != null && it.qty >= it.maxStock}
                            onClick={() => {
                              const r = setQty(it.key, it.qty + 1);
                              if (r?.clampedAtMax) {
                                setError(`حداکثر موجودی قابل سفارش برای «${it.name}» ${r.maxStock} عدد است.`);
                              } else {
                                setError('');
                              }
                            }}
                            className="w-9 h-9 border border-border grid place-items-center hover:border-nova disabled:opacity-30"
                            aria-label="افزایش"
                          >
                            <Plus size={14} />
                          </button>
                        </div>
                        <div className="text-left">
                          <div className="font-mono-tech text-xs text-nova">{formatPrice(it.price * it.qty)}</div>
                          {it.qty > 1 && (
                            <div className="font-mono-tech text-[10px] text-muted-foreground">
                              واحد: {formatPrice(it.price)}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                    <button type="button" onClick={() => removeItem(it.key)}
                      className="text-muted-foreground hover:text-sport self-start w-9 h-9 grid place-items-center shrink-0" aria-label="حذف">
                      <Trash2 size={16} />
                    </button>
                  </div>
                );
              })}
            </div>

            <div className="border-t border-border pt-4 space-y-3">
              <div className="flex gap-2">
                <input
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                  placeholder="کد تخفیف"
                  className="flex-1 h-11 bg-card/40 border border-border px-3 text-sm focus:border-nova outline-none"
                />
                <button
                  type="button"
                  onClick={applyCode}
                  disabled={checkingCode || !codeInput.trim()}
                  className="h-11 px-4 border border-nova text-nova text-sm font-bold hover:bg-nova/10 transition-colors disabled:opacity-40"
                >
                  {checkingCode ? '...' : 'اعمال'}
                </button>
              </div>
              {codeMsg && (
                <p className={`text-[11px] ${discount ? 'text-green-400' : 'text-sport'}`}>{codeMsg}</p>
              )}

              {discount && (
                <div className="flex justify-between items-center text-sm">
                  <span className="text-muted-foreground flex items-center gap-2">
                    <span>تخفیف {discount.code} ({discount.percent}٪)</span>
                    <button
                      type="button"
                      onClick={() => {
                        setDiscount(null);
                        setCodeMsg('');
                      }}
                      className="text-[10px] text-muted-foreground hover:text-sport underline"
                    >
                      حذف
                    </button>
                  </span>
                  <span className="font-mono-tech text-sport">− {formatPrice(discountAmount)}</span>
                </div>
              )}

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

              <div className="flex justify-between items-center text-sm">
                <span className="text-muted-foreground">جمع کالاها ({items.reduce((sum, it) => sum + (Number(it.qty) || 0), 0)} عدد)</span>
                <span className="font-mono-tech text-ghost">{formatPrice(total)}</span>
              </div>

              <div className="flex justify-between items-center text-sm">
                <span className="text-muted-foreground">هزینه ارسال ({SHIPPING_LABELS[shippingMethod]})</span>
                <span className="font-mono-tech text-ghost text-xs sm:text-sm">
                  {shippingCost > 0
                    ? formatPrice(shippingCost)
                    : freeThreshold > 0 && total >= freeThreshold
                      ? 'رایگان'
                      : 'بر عهده مشتری (پس از تأیید)'}
                </span>
              </div>

              <div className="flex justify-between items-center border-t border-border pt-3">
                <span className="font-mono-tech text-xs text-muted-foreground">مبلغ نهایی (برآورد)</span>
                <span className="font-display text-xl text-nova">{formatPrice(grandTotal)}</span>
              </div>
              {discount && (
                <div className="text-[11px] text-muted-foreground text-right">مبلغ پیش از تخفیف: {formatPrice(total)}</div>
              )}
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                {settings.payment_note}{' '}
                <Link to="/policies" onClick={() => setOpen(false)} className="text-nova hover:underline">قوانین خرید و مرجوعی</Link>
                {' '}·{' '}
                <Link to="/privacy" onClick={() => setOpen(false)} className="text-nova hover:underline">حریم خصوصی</Link>
              </p>
            </div>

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
                <p className="text-[11px] text-muted-foreground mt-1">وارد کردن کد پستی ۱۰ رقمی برای ارسال پستی/تیپاکس الزامی است.</p>
              )}
            </div>

            <button type="submit" disabled={!valid || submitting}
              className="w-full h-14 grid place-items-center bg-sport text-white font-bold clip-speed hover:scale-[1.02] transition-transform disabled:opacity-30 disabled:cursor-not-allowed">
              <span className="flex items-center gap-2 text-xs sm:text-sm">
                <ShoppingBag size={19} /> {submitting ? 'در حال ثبت درخواست سفارش…' : 'ثبت درخواست سفارش (نیازمند تأیید موجودی)'}
              </span>
            </button>
            {error && <p className="text-[11px] text-sport text-center leading-relaxed font-bold">{error}</p>}
            <p className="text-[11px] text-muted-foreground text-center">
              قیمت و موجودی از سرور بررسی می‌شود؛ شماره کارت پس از تأیید موجودی توسط مدیر ارسال خواهد شد.
            </p>
          </form>
        )}
      </div>
    </div>
  );
}

function Field({ label, value, onChange, placeholder, type = 'text', textarea }) {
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