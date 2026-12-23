import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Truck, Clock, Package, ExternalLink, AlertTriangle, CheckCircle2, Send, FileDown, Loader2, CreditCard, Copy, Check } from 'lucide-react';
import {
  STATUS_LABELS,
  STATUS_COLORS,
  PAYMENT_LABELS,
  PAYMENT_COLORS,
  SHIPPING_LABELS,
  formatPrice,
  toAsciiDigits,
  getCarrierTrackingUrl,
  normalizeOrderStatus,
} from '@/lib/brand';
import { useSeo } from '@/lib/useSeo';
import { ordersService } from '@/services/orders';
import { loadSavedCheckoutProfile } from '@/lib/customerProfile';
import { useStoreSettings } from '@/lib/useStoreSettings';
import { downloadOrderInvoicePdf } from '@/lib/invoicePdf';

const TRACK_STEPS = [
  { key: 'requested', label: 'ثبت درخواست' },
  { key: 'approved', label: 'تأیید موجودی و واریز' },
  { key: 'paid', label: 'تأیید پرداخت' },
  { key: 'shipped', label: 'تحویل به حمل' },
  { key: 'delivered', label: 'تحویل نهایی' },
];

function resolveStepIndex(canonicalStatus, paymentStatus) {
  if (canonicalStatus === 'delivered') return 4;
  if (canonicalStatus === 'handed_to_carrier' || canonicalStatus === 'in_transit') return 3;
  if (canonicalStatus === 'ready_for_shipping' || canonicalStatus === 'paid' || paymentStatus === 'paid') return 2;
  if (['awaiting_payment', 'payment_under_review', 'payment_rejected'].includes(canonicalStatus)) return 1;
  return 0;
}

export default function Track() {
  const [params] = useSearchParams();
  const [code, setCode] = useState(params.get('code') || '');
  const [phone, setPhone] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState('');
  const [copiedCard, setCopiedCard] = useState(false);
  const settings = useStoreSettings();

  useEffect(() => {
    const saved = loadSavedCheckoutProfile();
    if (saved?.phone) {
      setPhone((prev) => prev || saved.phone);
    }
  }, []);

  useSeo({
    title: 'پیگیری سفارش',
    description: 'وضعیت سفارش خود را با کد سفارش و شماره تماس پیگیری کنید.',
    noindex: true,
  });

  const search = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setResult(null);
    try {
      const cleanCode = toAsciiDigits(code).trim().toUpperCase();
      const cleanPhone = toAsciiDigits(phone).trim();
      const d = await ordersService.trackOrder(cleanCode, cleanPhone);
      if (d.found && d.order) {
        setResult(d.order);
      } else {
        setError(d.message || 'سفارشی با این کد و شماره تماس پیدا نشد.');
      }
    } catch {
      setError('خطا در جست‌وجو. دوباره تلاش کنید.');
    }
    setLoading(false);
  };

  return (
    <div className="pt-24 max-w-xl mx-auto px-5 pb-24">
      <div className="font-mono-tech text-xs text-nova tracking-widest mb-2">پیگیری آنلاین سفارش</div>
      <h1 className="font-fa-display text-3xl mb-2">پیگیری سفارش</h1>
      <p className="text-xs text-muted-foreground mb-6 leading-relaxed">
        برای حفظ حریم خصوصی، پیگیری تنها با تطابق هم‌زمان کد سفارش و شماره تماس ثبت‌شده انجام می‌شود و اطلاعات شخصی (آدرس و کد پستی) نمایش داده نمی‌شود.
      </p>

      <form onSubmit={search} className="space-y-4">
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="کد سفارش (مثلاً NV-261214-4821)"
          className="w-full h-12 bg-card/40 border border-border px-3 text-sm focus:border-nova outline-none"
          dir="ltr"
        />
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="شماره تماس ثبت‌شده (مثلاً 0915xxxxxxx)"
          type="tel"
          className="w-full h-12 bg-card/40 border border-border px-3 text-sm focus:border-nova outline-none"
          dir="ltr"
        />
        <button
          disabled={loading || !code.trim() || !phone.trim()}
          className="w-full h-12 bg-nova text-white font-bold clip-speed hover:scale-[1.01] transition-transform disabled:opacity-40"
        >
          {loading ? 'در حال استعلام…' : 'جست‌وجو و استعلام وضعیت'}
        </button>
      </form>

      {error && (
        <div className="mt-4 border border-sport/50 bg-sport/10 p-3 text-sm text-sport leading-relaxed">
          {error}
        </div>
      )}

      {result && (() => {
        const canonicalStatus = normalizeOrderStatus(result.status);
        const isTerminalRejected = canonicalStatus === 'rejected';
        const isTerminalCancelled = canonicalStatus === 'cancelled' || canonicalStatus === 'expired';
        const stepIdx = resolveStepIndex(canonicalStatus, result.payment_status);

        return (
        <div className="mt-6 border border-border bg-card/30 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono-tech text-sm text-nova font-bold" dir="ltr">{result.order_code}</span>
            <span className={`text-[11px] font-mono-tech px-2.5 py-1 border ${STATUS_COLORS[canonicalStatus] || STATUS_COLORS[result.status] || 'border-border'}`}>
              {STATUS_LABELS[canonicalStatus] || STATUS_LABELS[result.status] || result.status}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className={`text-[11px] font-mono-tech px-2.5 py-1 border ${PAYMENT_COLORS[result.payment_status || 'unpaid']}`}>
              پرداخت: {PAYMENT_LABELS[result.payment_status || 'unpaid']}
            </span>
            {['awaiting_payment', 'payment_rejected'].includes(canonicalStatus) &&
              result.payment_status !== 'paid' &&
              result.reservation_expires_at && (
              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                <Clock size={12} className="text-nova" />
                مهلت رزرو موجودی تا {new Date(result.reservation_expires_at).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
          </div>

          {!isTerminalRejected && !isTerminalCancelled && (
            <div className="grid grid-cols-5 gap-1.5 pt-1">
              {TRACK_STEPS.map((st, idx) => {
                const done = idx < stepIdx || (idx === 4 && canonicalStatus === 'delivered');
                const active = idx === stepIdx && canonicalStatus !== 'delivered';
                return (
                  <div key={st.key} className="text-center space-y-1">
                    <div
                      className={`h-1.5 w-full ${
                        done ? 'bg-green-500' : active ? 'bg-nova' : 'bg-border'
                      }`}
                    />
                    <div
                      className={`text-[10px] leading-tight ${
                        done ? 'text-green-400' : active ? 'text-nova font-bold' : 'text-muted-foreground/70'
                      }`}
                    >
                      {st.label}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {isTerminalRejected && result.reject_reason && (
            <div className="border border-sport/50 bg-sport/10 p-3 text-xs text-sport flex items-start gap-2 leading-relaxed">
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <div>
                <strong>علت رد درخواست:</strong> {result.reject_reason}
              </div>
            </div>
          )}

          {/* Non-PII ordered items list */}
          {Array.isArray(result.items) && result.items.length > 0 ? (
            <div className="border-t border-border pt-3 space-y-2">
              <div className="font-mono-tech text-[10px] text-muted-foreground flex items-center gap-1.5">
                <Package size={12} className="text-nova" /> اقلام سفارش
              </div>
              {result.items.map((it, idx) => (
                <div key={idx} className="flex items-center justify-between text-xs border border-border/60 bg-background/50 px-3 py-2">
                  <div>
                    <span className="font-bold">{it.productName}</span>
                    <span className="font-mono-tech text-[10px] text-muted-foreground mr-2">
                      ({it.productCode}) • سایز {it.size}{it.color ? ` • ${it.color}` : ''}
                    </span>
                  </div>
                  <span className="font-mono-tech text-nova">× {it.quantity}</span>
                </div>
              ))}
            </div>
          ) : result.items_summary ? (
            <div className="font-mono-tech text-xs text-muted-foreground border-t border-border pt-3">
              {result.items_summary}
            </div>
          ) : null}

          <div className="space-y-1.5 text-xs text-muted-foreground border-t border-border pt-3">
            {result.shipping_method && (
              <div className="flex justify-between">
                <span>روش ارسال</span>
                <span className="text-ghost">{SHIPPING_LABELS[result.shipping_method] || result.shipping_method}</span>
              </div>
            )}
            {result.carrier && (
              <div className="flex justify-between">
                <span>شرکت حمل</span>
                <span className="text-ghost">{result.carrier}</span>
              </div>
            )}
            {result.tracking_code && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>کد رهگیری مرسوله</span>
                <div className="flex items-center gap-2">
                  <span className="text-nova font-mono-tech font-bold" dir="ltr">{result.tracking_code}</span>
                  {getCarrierTrackingUrl(result.carrier || result.shipping_method) && (
                    <a
                      href={getCarrierTrackingUrl(result.carrier || result.shipping_method)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-nova border border-nova/50 px-2 py-0.5 hover:bg-nova/10"
                    >
                      رهگیری در سایت شرکت حمل <ExternalLink size={11} />
                    </a>
                  )}
                </div>
              </div>
            )}
            {result.handed_to_carrier_at && (
              <div className="flex justify-between">
                <span>تحویل به شرکت حمل</span>
                <span className="text-ghost">{new Date(result.handed_to_carrier_at).toLocaleString('fa-IR')}</span>
              </div>
            )}
            {result.subtotal > 0 && (
              <div className="flex justify-between pt-2 border-t border-border/50">
                <span>جمع کالاها</span>
                <span className="font-mono-tech text-ghost">{formatPrice(result.subtotal)}</span>
              </div>
            )}
            {result.discount_amount > 0 && (
              <div className="flex justify-between">
                <span>تخفیف</span>
                <span className="font-mono-tech text-sport">− {formatPrice(result.discount_amount)}</span>
              </div>
            )}
            {result.shipping_cost > 0 && (
              <div className="flex justify-between">
                <span>هزینه ارسال</span>
                <span className="font-mono-tech text-ghost">{formatPrice(result.shipping_cost)}</span>
              </div>
            )}
            <div className="flex justify-between text-sm font-bold pt-2 border-t border-border/50">
              <span className="text-ghost">مبلغ نهایی</span>
              <span className="font-mono-tech text-nova">{formatPrice(result.total)}</span>
            </div>
          </div>

          {result.created_date && (
            <div className="text-[11px] text-muted-foreground">
              زمان ثبت سفارش: {new Date(result.created_date).toLocaleString('fa-IR')}
            </div>
          )}

          <div className="flex items-start gap-2 pt-2 border-t border-border text-xs text-muted-foreground leading-relaxed">
            {canonicalStatus === 'delivered' ? (
              <CheckCircle2 size={15} className="text-green-400 shrink-0 mt-0.5" />
            ) : (
              <Truck size={15} className="text-nova shrink-0 mt-0.5" />
            )}
            <span>
              {canonicalStatus === 'awaiting_admin_confirmation'
                ? 'درخواست شما دریافت شده و در انتظار بررسی و تأیید موجودی توسط مدیر فروشگاه است. بلافاصله پس از تأیید، شماره کارت در ربات تلگرام ارسال می‌شود.'
                : canonicalStatus === 'rejected'
                  ? 'متأسفانه موجودی درخواستی این سفارش توسط مدیریت فروشگاه تأیید نشد.'
                  : canonicalStatus === 'cancelled'
                    ? 'این سفارش لغو شده است.'
                    : canonicalStatus === 'expired'
                      ? 'مهلت واریز این سفارش به پایان رسیده و منقضی شده است.'
                      : canonicalStatus === 'delivered'
                        ? 'این سفارش با موفقیت تحویل شده است.'
                        : result.payment_status === 'paid'
                          ? result.tracking_code
                            ? 'سفارش شما به شرکت حمل تحویل داده شده و از طریق کد رهگیری بالا قابل پیگیری است.'
                            : 'پرداخت شما تأیید شده است و بسته پس از آماده‌سازی حداکثر ظرف ۲۴ ساعت به شرکت حمل تحویل داده می‌شود.'
                          : canonicalStatus === 'payment_under_review' ||
                              result.payment_status === 'receipt_received' ||
                              result.payment_status === 'under_review' ||
                              result.payment_status === 'pending_verification'
                            ? 'رسید پرداخت شما دریافت شده و در صف بررسی و تطبیق بانکی مدیریت فروشگاه است.'
                            : canonicalStatus === 'payment_rejected' || result.payment_status === 'rejected'
                              ? 'رسید قبلی تأیید نشد؛ لطفاً تصویر واضح رسید واریز را مجدداً در ربات تلگرام ارسال کنید.'
                              : 'موجودی سفارش شما تأیید شده است و اکنون در انتظار واریز و ارسال تصویر رسید از طریق ربات تلگرام می‌باشد.'}
            </span>
          </div>

          {result.payment_instructions &&
            ['awaiting_payment', 'payment_rejected'].includes(canonicalStatus) &&
            result.payment_status !== 'paid' && (
              <div className="border border-green-500/40 bg-green-500/5 p-3.5 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-green-400 inline-flex items-center gap-1.5">
                    <CreditCard size={15} /> اطلاعات واریز بانکی سفارش {result.order_code}
                  </span>
                  <span className="font-mono-tech text-nova font-bold">{formatPrice(result.total)}</span>
                </div>
                <div className="grid sm:grid-cols-2 gap-2 bg-background/60 border border-border/60 p-2.5">
                  <div>
                    <span className="text-[10px] text-muted-foreground block">نام صاحب حساب</span>
                    <span className="font-bold text-ghost">{result.payment_instructions.card_holder}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-muted-foreground block">نام بانک</span>
                    <span className="font-bold text-ghost">{result.payment_instructions.bank_name}</span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 bg-background/80 border border-border p-2.5">
                  <span className="font-mono-tech text-sm font-bold text-ghost tracking-wider" dir="ltr">
                    {String(result.payment_instructions.card_number || '').replace(/(\d{4})(?=\d)/g, '$1 ')}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(String(result.payment_instructions.card_number || '').replace(/\D/g, ''));
                      setCopiedCard(true);
                      setTimeout(() => setCopiedCard(false), 2000);
                    }}
                    className="h-8 px-2.5 border border-nova/50 text-nova text-[11px] font-bold hover:bg-nova/10 inline-flex items-center gap-1"
                  >
                    {copiedCard ? <Check size={12} /> : <Copy size={12} />}
                    {copiedCard ? 'کپی شد' : 'کپی شماره کارت'}
                  </button>
                </div>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  پس از واریز مبلغ دقیق، تصویر واضح رسید پرداخت را در بات تلگرام ارسال کنید؛ در صورت عدم استفاده از تلگرام نیز سفارش شما معتبر است و می‌توانید رسید را با هماهنگی پشتیبانی فروشگاه
                  {settings?.phone ? ` (${settings.phone})` : ''} ارسال نمایید. پرداخت تنها پس از تأیید واقعی واریز در حساب بانکی نهایی می‌شود.
                </p>
              </div>
            )}

          {result.telegram_linked &&
            !isTerminalRejected &&
            !isTerminalCancelled &&
            result.payment_status !== 'paid' && (
              <div className="border border-green-500/30 bg-green-500/5 p-3 text-xs text-green-300 flex items-center gap-2">
                <CheckCircle2 size={15} className="shrink-0" />
                <span>این سفارش به بات تلگرام شما متصل است و پیام‌های وضعیت و پرداخت به‌صورت خودکار در تلگرام ارسال می‌شوند.</span>
              </div>
            )}

          {result.telegram_deep_link &&
            !result.telegram_linked &&
            !isTerminalRejected &&
            !isTerminalCancelled &&
            result.payment_status !== 'paid' && (
              <div className="border border-nova/40 bg-nova/10 p-3.5 space-y-2.5">
                <p className="text-xs text-ghost leading-relaxed">
                  {canonicalStatus === 'awaiting_payment' ||
                  canonicalStatus === 'payment_rejected' ||
                  result.payment_status === 'rejected'
                    ? 'برای دریافت شماره کارت و ارسال تصویر رسید واریز، از دکمه زیر وارد بات تلگرام شوید و Start را بزنید:'
                    : canonicalStatus === 'payment_under_review' ||
                        result.payment_status === 'receipt_received' ||
                        result.payment_status === 'under_review' ||
                        result.payment_status === 'pending_verification'
                      ? 'رسید شما در صف بررسی بانکی است؛ برای دریافت خودکار نتیجه تأیید یا کد رهگیری، به بات تلگرام متصل شوید:'
                      : 'برای دریافت خودکار شماره کارت بلافاصله پس از تأیید موجودی مدیر، سفارش را به بات تلگرام متصل کنید:'}
                </p>
                <a
                  href={result.telegram_deep_link}
                  target="_blank"
                  rel="noreferrer"
                  className="w-full min-h-11 py-2.5 inline-flex items-center justify-center gap-2 bg-nova text-white text-xs font-bold clip-speed hover:scale-[1.01] transition-transform px-4 text-center leading-snug"
                >
                  <Send size={15} className="shrink-0" />
                  <span>اتصال به بات تلگرام برای دریافت پیام‌های سفارش و ارسال رسید پرداخت</span>
                </a>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  در صورت دسترسی نداشتن به تلگرام، سفارش شما همچنان معتبر است؛ برای دریافت شماره کارت و هماهنگی ارسال رسید با پشتیبانی فروشگاه
                  {settings?.phone ? ` (${settings.phone})` : ''} تماس بگیرید و کد سفارش <span className="font-mono-tech text-ghost" dir="ltr">{result.order_code}</span> را اعلام کنید.
                </p>
              </div>
            )}

          {!result.telegram_deep_link &&
            !result.telegram_linked &&
            !isTerminalRejected &&
            !isTerminalCancelled &&
            result.payment_status !== 'paid' && (
              <div className="border border-border bg-card/40 p-3 text-xs text-muted-foreground leading-relaxed">
                سفارش شما ثبت و معتبر است. اگر لینک مستقیم بات تلگرام موقتاً نمایش داده نمی‌شود یا به تلگرام دسترسی ندارید، برای دریافت اطلاعات واریز و هماهنگی ارسال رسید با پشتیبانی فروشگاه
                {settings?.phone ? ` (${settings.phone})` : ''} تماس بگیرید و کد سفارش <span className="font-mono-tech text-ghost" dir="ltr">{result.order_code}</span> را اعلام کنید.
              </div>
            )}

          <div className="pt-2 border-t border-border space-y-2">
            <button
              type="button"
              disabled={downloadingPdf}
              onClick={async () => {
                setDownloadingPdf(true);
                setPdfError('');
                try {
                  await downloadOrderInvoicePdf({
                    order: result,
                    settings,
                    includeCustomerPii: false,
                  });
                } catch (err) {
                  setPdfError(err?.message || 'صدور فایل PDF ناموفق بود. لطفاً دوباره تلاش کنید.');
                } finally {
                  setDownloadingPdf(false);
                }
              }}
              className="w-full h-11 inline-flex items-center justify-center gap-2 border border-nova text-nova text-xs font-bold hover:bg-nova/10 transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {downloadingPdf ? <Loader2 size={15} className="animate-spin" /> : <FileDown size={15} />}
              <span>{downloadingPdf ? 'در حال آماده‌سازی فاکتور PDF...' : 'دانلود فاکتور رسمی خرید (PDF)'}</span>
            </button>
            {pdfError && <p className="text-[11px] text-sport text-center">{pdfError}</p>}
          </div>
        </div>
        );
      })()}
    </div>
  );
}