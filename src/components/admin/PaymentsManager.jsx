import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  Loader2,
  Receipt,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
  ZoomIn,
} from 'lucide-react';
import { PAYMENT_COLORS, PAYMENT_LABELS, STATUS_LABELS, formatPrice, normalizeOrderStatus } from '@/lib/brand';
import { telegramService } from '@/services/telegram';
import { ordersService } from '@/services/orders';
import ApproveDiagnosticPanel from '@/components/admin/ApproveDiagnosticPanel';

function computeSlaState(order) {
  if (order.paymentStatus !== 'paid') return null;
  const st = normalizeOrderStatus(order.status);
  if (
    ['handed_to_carrier', 'in_transit', 'delivered', 'cancelled', 'rejected', 'expired'].includes(st) ||
    order.handedToCarrierAt
  ) {
    return null;
  }
  const paidMs = Date.parse(order.paidAt || '');
  if (!Number.isFinite(paidMs)) return null;
  const elapsedHours = (Date.now() - paidMs) / (60 * 60 * 1000);
  if (elapsedHours >= 24) {
    return { level: 'overdue', hours: Math.floor(elapsedHours), label: `تأخیر ارسال (${Math.floor(elapsedHours)} ساعت از پرداخت)` };
  }
  if (elapsedHours >= 20) {
    return { level: 'warning', hours: Math.floor(elapsedHours), label: `نزدیک مهلت ۲۴ ساعته (${Math.floor(elapsedHours)} ساعت)` };
  }
  return { level: 'ok', hours: Math.floor(elapsedHours), label: `${Math.max(0, 24 - Math.floor(elapsedHours))} ساعت تا مهلت ارسال` };
}

function SecureReceiptPreview({ orderId, hasReceipt, onZoom }) {
  const [blobUrl, setBlobUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!hasReceipt || !orderId) return undefined;
    let active = true;
    let createdUrl = '';
    setLoading(true);
    setError('');
    telegramService
      .fetchReceiptImageBlobUrl(orderId)
      .then((url) => {
        createdUrl = url;
        if (active) setBlobUrl(url);
        else URL.revokeObjectURL(url);
      })
      .catch((err) => {
        if (active) setError(err?.message || 'خطا در دریافت تصویر رسید.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [orderId, hasReceipt]);

  if (!hasReceipt) {
    return (
      <div className="w-full h-36 border border-dashed border-border bg-card/30 grid place-items-center text-center p-3">
        <span className="text-[11px] text-muted-foreground">هنوز تصویر رسیدی توسط مشتری ارسال نشده است</span>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="w-full h-36 border border-border bg-card/30 grid place-items-center">
        <Loader2 size={20} className="animate-spin text-nova" />
      </div>
    );
  }

  if (error || !blobUrl) {
    return (
      <div className="w-full h-36 border border-sport/40 bg-sport/5 grid place-items-center text-center p-3">
        <span className="text-[11px] text-sport">{error || 'بارگذاری تصویر رسید ناموفق بود'}</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onZoom?.(blobUrl)}
      className="group relative w-full h-44 border border-border bg-black/50 overflow-hidden block"
      title="مشاهده در اندازه کامل"
    >
      <img src={blobUrl} alt="رسید واریز مشتری" className="w-full h-full object-contain" />
      <span className="absolute bottom-2 left-2 bg-background/85 border border-border px-2 py-1 text-[10px] text-nova inline-flex items-center gap-1 opacity-90 group-hover:opacity-100">
        <ZoomIn size={12} /> بزرگ‌نمایی رسید
      </span>
    </button>
  );
}

const VERIFICATION_METHOD_LABELS = {
  manual_bank_account_check: 'بررسی دستی حساب بانکی فروشگاه',
  bank_statement_reconciliation: 'تطبیق صورت‌حساب / گردش بانکی',
};

const RISK_META = {
  critical: { label: 'ریسک بحرانی', cls: 'border-sport text-sport bg-sport/10' },
  high: { label: 'ریسک بالا', cls: 'border-orange-400 text-orange-300 bg-orange-500/10' },
  medium: { label: 'ریسک متوسط', cls: 'border-amber-400 text-amber-300 bg-amber-500/10' },
  low: { label: 'بررسی عادی', cls: 'border-border text-muted-foreground bg-background/60' },
};

function normalizeRefPreview(raw) {
  const digits = { '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9', '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };
  return String(raw || '').replace(/[۰-۹٠-٩]/g, (c) => digits[c] || c).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function ReceiptProofAnalysis({ order }) {
  const [proof, setProof] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!order?.paymentProofId) {
      setProof(null);
      return undefined;
    }
    let active = true;
    setLoading(true);
    telegramService
      .fetchPaymentProof(order.id)
      .then((res) => {
        if (active && res?.ok && res?.hasProof) {
          setProof(res.proof);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [order?.id, order?.paymentProofId]);

  if (!order?.paymentProofId) return null;
  if (loading) {
    return (
      <div className="border border-border/60 bg-background/40 p-2.5 text-[11px] text-muted-foreground flex items-center gap-2">
        <Loader2 size={13} className="animate-spin text-nova" />
        در حال بارگذاری گزارش بررسی امنیتی رسید...
      </div>
    );
  }
  if (!proof) return null;

  const risk = RISK_META[proof.riskLevel] || RISK_META.medium;
  const dupIds = Array.isArray(proof.duplicateMatchOrderIds) ? proof.duplicateMatchOrderIds : [];
  const reusedRefIds = Array.isArray(proof.reusedTxRefOrderIds) ? proof.reusedTxRefOrderIds : [];
  const warnings = Array.isArray(proof.flagMessagesFa) ? proof.flagMessagesFa : [];

  const checkBadge = (label, value) => {
    if (value === true) return <span key={label} className="px-1.5 py-0.5 border border-green-500/40 text-green-400 bg-green-500/5">{label}: منطبق</span>;
    if (value === false) return <span key={label} className="px-1.5 py-0.5 border border-sport/60 text-sport bg-sport/10">{label}: نامنطبق</span>;
    return <span key={label} className="px-1.5 py-0.5 border border-border text-muted-foreground">{label}: نامشخص</span>;
  };

  return (
    <div className="border border-amber-400/40 bg-amber-500/5 p-3 space-y-2 text-[11px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold text-ghost inline-flex items-center gap-1.5">
          <ShieldAlert size={14} className="text-amber-300" />
          تحلیل کمکی رسید (هرگز اثبات واریز نیست)
        </span>
        <span className={`px-2 py-0.5 border font-bold ${risk.cls}`}>{risk.label}</span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {checkBadge('مبلغ', proof.amountMatches)}
        {checkBadge('کارت مقصد', proof.destinationCardMatches)}
        {checkBadge('نام صاحب حساب', proof.destinationHolderMatches)}
        {checkBadge('بانک مقصد', proof.destinationBankMatches)}
        {checkBadge('تاریخ', proof.dateWithinOrderWindow)}
        {proof.orderExpired && (
          <span className="px-1.5 py-0.5 border border-sport text-sport bg-sport/10 font-bold">سفارش منقضی‌شده</span>
        )}
      </div>

      <div className="grid sm:grid-cols-2 gap-1.5 text-muted-foreground">
        <div>
          مبلغ استخراج‌شده (OCR):{' '}
          <span className="font-mono-tech text-ghost">
            {proof.extractedAmountToman != null ? formatPrice(proof.extractedAmountToman) : 'نامشخص'}
          </span>
        </div>
        <div>
          کد پیگیری استخراج‌شده:{' '}
          <span className="font-mono-tech text-ghost" dir="ltr">
            {proof.txRefNormalized || 'نامشخص'}
          </span>
        </div>
      </div>

      {dupIds.length > 0 && (
        <div className="border border-sport/60 bg-sport/10 text-sport p-2 font-bold">
          هشدار تصویر تکراری: مشابه رسید سفارش‌های ({dupIds.join(', ')})
        </div>
      )}
      {reusedRefIds.length > 0 && (
        <div className="border border-sport/60 bg-sport/10 text-sport p-2 font-bold">
          هشدار کد پیگیری تکراری: قبلاً در سفارش‌های ({reusedRefIds.join(', ')}) ثبت شده است
        </div>
      )}

      {warnings.length > 0 && (
        <ul className="list-disc pr-4 space-y-0.5 text-amber-200/90">
          {warnings.slice(0, 6).map((msg, i) => (
            <li key={i}>{msg}</li>
          ))}
        </ul>
      )}

      <div className="text-[10px] text-amber-300/90 border-t border-amber-400/20 pt-1.5">
        خروجی OCR و تشخیص هوش مصنوعی صرفاً کمکی است و اثبات قطعی دریافت وجه یا اصالت تصویر محسوب نمی‌شود. پیش از تأیید، واریز را شخصاً در حساب بانکی فروشگاه بررسی کنید.
      </div>
    </div>
  );
}

export default function PaymentsManager({ orders = [], error, onReload }) {
  const [filter, setFilter] = useState('pending_review');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState('');
  const [rejectOpenId, setRejectOpenId] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [approveDrafts, setApproveDrafts] = useState({});
  const [feedback, setFeedback] = useState(null);
  const [zoomUrl, setZoomUrl] = useState('');
  const [slaChecking, setSlaChecking] = useState(false);
  const [diagOpenId, setDiagOpenId] = useState('');
  const [diagBusyId, setDiagBusyId] = useState('');
  const [diagResults, setDiagResults] = useState({});
  const [diagLastFailures, setDiagLastFailures] = useState({});
  const [diagErrors, setDiagErrors] = useState({});
  const [tgStatuses, setTgStatuses] = useState({});
  const [resendPayBusyId, setResendPayBusyId] = useState('');

  const activeOrderIdsKey = orders
    .filter((o) => !['rejected', 'cancelled', 'expired'].includes(normalizeOrderStatus(o.status)))
    .slice(0, 100)
    .map((o) => o.id)
    .join(',');

  useEffect(() => {
    const ids = activeOrderIdsKey ? activeOrderIdsKey.split(',').filter(Boolean) : [];
    if (ids.length === 0) {
      setTgStatuses({});
      return undefined;
    }
    let active = true;
    telegramService
      .getOrdersTelegramStatus(ids)
      .then((res) => {
        if (active && res?.ok && res?.statuses) {
          setTgStatuses(res.statuses);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [activeOrderIdsKey]);

  const TG_STATE_META = {
    sent: { label: 'پیام پرداخت: ارسال‌شده', cls: 'border-green-500/50 text-green-400 bg-green-500/10' },
    pending: { label: 'پیام پرداخت: در انتظار ارسال', cls: 'border-amber-400/50 text-amber-300 bg-amber-500/10' },
    failed: { label: 'پیام پرداخت: ناموفق', cls: 'border-sport/60 text-sport bg-sport/10' },
    customer_not_linked: { label: 'پیام پرداخت: مشتری متصل نشده', cls: 'border-border text-muted-foreground bg-card/40' },
  };

  const handleResendPaymentRequest = async (order) => {
    if (resendPayBusyId) return;
    setResendPayBusyId(order.id);
    setFeedback(null);
    try {
      const currentState = tgStatuses[order.id]?.state;
      const res = await telegramService.resendPaymentRequest(order.id, {
        forceResend: currentState === 'failed' || currentState === 'sent',
      });
      const fresh = await telegramService.getOrdersTelegramStatus([order.id]).catch(() => null);
      if (fresh?.ok && fresh?.statuses) {
        setTgStatuses((prev) => ({ ...prev, ...fresh.statuses }));
      }
      if (res?.state === 'sent') {
        setFeedback({
          ok: true,
          text: res.duplicate
            ? `پیام درخواست پرداخت سفارش ${order.orderCode} قبلاً ارسال شده بود.`
            : `پیام درخواست پرداخت سفارش ${order.orderCode} با موفقیت به تلگرام مشتری ارسال شد.`,
        });
      } else {
        setFeedback({
          ok: false,
          text: res?.errorMessageFa || res?.message || 'ارسال مجدد پیام پرداخت ناموفق بود.',
        });
      }
    } catch (err) {
      setFeedback({ ok: false, text: err?.message || 'خطا در ارسال مجدد پیام پرداخت.' });
    } finally {
      setResendPayBusyId('');
    }
  };

  const loadApproveDiagnostic = async (orderId, traceId = '') => {
    setDiagOpenId(orderId);
    setDiagBusyId(orderId);
    setDiagErrors((prev) => ({ ...prev, [orderId]: '' }));
    try {
      const report = await telegramService.diagnoseOrderApprove(orderId, traceId);
      if (report?.unauthorized) {
        setDiagErrors((prev) => ({ ...prev, [orderId]: report.message || 'نشست مدیریت منقضی شده است.' }));
      } else if (!report?._httpOk && !report?.traceId) {
        setDiagErrors((prev) => ({ ...prev, [orderId]: report?.message || 'دریافت گزارش تشخیصی ناموفق بود.' }));
      } else {
        setDiagResults((prev) => ({ ...prev, [orderId]: report }));
      }
    } catch (err) {
      setDiagErrors((prev) => ({ ...prev, [orderId]: err?.message || 'خطا در ارتباط با مسیر تشخیصی.' }));
    } finally {
      setDiagBusyId('');
    }
  };

  const isClosed = (o) => ['rejected', 'cancelled', 'expired'].includes(normalizeOrderStatus(o.status));

  const isPendingReviewPayment = (status) =>
    status === 'pending_verification' || status === 'receipt_received' || status === 'under_review';

  const counts = {
    pending_review: orders.filter((o) => isPendingReviewPayment(o.paymentStatus) && !isClosed(o)).length,
    awaiting_payment: orders.filter((o) => {
      const st = normalizeOrderStatus(o.status);
      return ['awaiting_payment', 'payment_rejected'].includes(st) && o.paymentStatus !== 'paid';
    }).length,
    awaiting_approval: orders.filter(
      (o) => normalizeOrderStatus(o.status) === 'awaiting_admin_confirmation'
    ).length,
    paid: orders.filter((o) => o.paymentStatus === 'paid').length,
    sla: orders.filter((o) => {
      const s = computeSlaState(o);
      return s && (s.level === 'warning' || s.level === 'overdue');
    }).length,
    all: orders.length,
  };

  const filtered = orders.filter((o) => {
    const st = normalizeOrderStatus(o.status);
    const closed = isClosed(o);
    if (filter === 'pending_review') {
      if (closed || !isPendingReviewPayment(o.paymentStatus)) return false;
    } else if (filter === 'awaiting_payment') {
      if (!['awaiting_payment', 'payment_rejected'].includes(st) || o.paymentStatus === 'paid') return false;
    } else if (filter === 'awaiting_approval') {
      if (st !== 'awaiting_admin_confirmation') return false;
    } else if (filter === 'paid') {
      if (o.paymentStatus !== 'paid') return false;
    } else if (filter === 'sla') {
      const s = computeSlaState(o);
      if (!s || (s.level !== 'warning' && s.level !== 'overdue')) return false;
    }

    if (!search.trim()) return true;
    const term = search.trim().toLowerCase();
    return (
      o.orderCode?.toLowerCase().includes(term) ||
      o.customerName?.toLowerCase().includes(term) ||
      o.phone?.includes(term) ||
      o.telegramUsername?.toLowerCase().includes(term)
    );
  });

  const defaultDraft = {
    paymentRef: '',
    verificationMethod: 'manual_bank_account_check',
    bankCreditVerified: false,
    adminNote: '',
  };
  const getDraft = (id) => approveDrafts[id] || defaultDraft;
  const setDraftField = (id, field, val) => {
    setApproveDrafts((prev) => ({
      ...prev,
      [id]: { ...(prev[id] || defaultDraft), [field]: val },
    }));
  };

  const handleApprove = async (order) => {
    if (busyId) return;
    const draft = getDraft(order.id);
    const normalizedRef = normalizeRefPreview(draft.paymentRef);
    if (!draft.bankCreditVerified) {
      setFeedback({ ok: false, text: 'ابتدا باید تیک تأیید مشاهده واقعی واریز در حساب بانکی فروشگاه را بزنید.' });
      return;
    }
    if (normalizedRef.length < 4) {
      setFeedback({ ok: false, text: 'وارد کردن شماره پیگیری/ارجاع بانکی معتبر (حداقل ۴ کاراکتر) الزامی است.' });
      return;
    }
    setBusyId(order.id);
    setFeedback(null);
    try {
      const res = await ordersService.confirmOrderPayment(order.id, {
        paymentRef: normalizedRef,
        verificationMethod: draft.verificationMethod,
        bankCreditVerified: true,
        adminNote: draft.adminNote,
      });
      const custPart = res.customerLinked
        ? res.customerNotified
          ? ` پیام تأیید پرداخت به تلگرام مشتری ارسال شد${res.customerMessageId ? ` (msg #${res.customerMessageId})` : ''}.`
          : ` هشدار: ارسال پیام به تلگرام مشتری ناموفق بود (${res.customerError || 'خطا'}).`
        : ' (مشتری هنوز به ربات متصل نشده بود)';
      setFeedback({
        ok: true,
        text: `پرداخت سفارش ${order.orderCode} پس از تأیید دستی حساب بانکی ثبت شد و مهلت ارسال ۲۴ ساعته آغاز گردید.${custPart}`,
      });
      await onReload?.();
    } catch (err) {
      setFeedback({ ok: false, text: err?.message || 'خطا در تأیید پرداخت.' });
    } finally {
      setBusyId('');
    }
  };

  const handleReject = async (order) => {
    if (busyId) return;
    const reason = rejectReason.trim();
    if (reason.length < 3) {
      setFeedback({ ok: false, text: 'لطفاً دلیل رد رسید را به‌طور شفاف وارد کنید (حداقل ۳ کاراکتر).' });
      return;
    }
    setBusyId(order.id);
    setFeedback(null);
    try {
      const res = await ordersService.rejectPaymentRequest(order.id, { reason });
      setRejectOpenId('');
      setRejectReason('');
      setFeedback({
        ok: true,
        text: `رسید سفارش ${order.orderCode} رد شد.${res.customerNotified ? ' دلیل رد برای مشتری در تلگرام ارسال شد.' : ''}`,
      });
      await onReload?.();
    } catch (err) {
      setFeedback({ ok: false, text: err?.message || 'خطا در رد رسید.' });
    } finally {
      setBusyId('');
    }
  };

  const handleSlaCheck = async () => {
    if (slaChecking) return;
    setSlaChecking(true);
    setFeedback(null);
    try {
      const res = await telegramService.runSlaCheck();
      if (res.ok) {
        setFeedback({
          ok: true,
          text: `بررسی SLA انجام شد: ${res.checked} سفارش پرداخت‌شده در انتظار ارسال بررسی شد (هشدار ۲۰ ساعته: ${res.warnings20hSent}، هشدار تأخیر ۲۴ ساعته: ${res.overdue24hSent}).`,
        });
        await onReload?.();
      } else {
        setFeedback({ ok: false, text: `بررسی SLA انجام نشد: ${res.skippedReason || res.error || 'خطای سرور'}` });
      }
    } catch (err) {
      setFeedback({ ok: false, text: err?.message || 'خطا در بررسی SLA.' });
    } finally {
      setSlaChecking(false);
    }
  };

  if (error) {
    return (
      <div className="border border-sport/40 bg-card/40 p-8 text-center space-y-3">
        <AlertTriangle size={24} className="text-sport mx-auto" />
        <p className="text-sm text-ghost">{error}</p>
        <button
          type="button"
          onClick={onReload}
          className="h-10 px-4 border border-nova text-nova text-xs font-bold inline-flex items-center gap-2"
        >
          <RefreshCw size={14} /> تلاش مجدد
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {[
            { key: 'pending_review', label: `در انتظار بررسی رسید (${counts.pending_review})` },
            { key: 'awaiting_payment', label: `در انتظار واریز / رسید مجدد (${counts.awaiting_payment})` },
            { key: 'awaiting_approval', label: `در انتظار تأیید موجودی (${counts.awaiting_approval})` },
            { key: 'paid', label: `پرداخت‌شده (${counts.paid})` },
            { key: 'sla', label: `هشدار SLA ۲۰/۲۴ ساعته (${counts.sla})` },
            { key: 'all', label: `همه (${counts.all})` },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setFilter(item.key)}
              className={`h-10 px-3 text-xs font-bold border transition-colors ${
                filter === item.key
                  ? 'border-nova text-nova bg-nova/10'
                  : 'border-border text-muted-foreground hover:border-ghost'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          disabled={slaChecking}
          onClick={handleSlaCheck}
          className="h-10 px-3 border border-amber-400/50 text-amber-300 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-amber-500/10 disabled:opacity-50"
        >
          {slaChecking ? <Loader2 size={14} className="animate-spin" /> : <Clock size={14} />}
          بررسی فوری هشدارهای ۲۰ و ۲۴ ساعته
        </button>
      </div>

      <div className="flex flex-wrap gap-3 items-center">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="جستجو با شماره سفارش، نام مشتری، شماره تماس یا آیدی تلگرام..."
          className="flex-1 min-w-[220px] h-11 bg-card border border-border px-3 text-sm focus:border-nova outline-none"
        />
        <button
          type="button"
          onClick={onReload}
          className="h-11 px-4 border border-border text-xs text-muted-foreground hover:border-nova hover:text-nova inline-flex items-center gap-1.5"
        >
          <RefreshCw size={14} /> بروزرسانی
        </button>
      </div>

      {feedback && (
        <div
          className={`flex items-start gap-2 text-xs p-3 border ${
            feedback.ok
              ? 'border-green-500/40 text-green-400 bg-green-500/5'
              : 'border-sport/40 text-sport bg-sport/5'
          }`}
        >
          {feedback.ok ? <CheckCircle2 size={15} className="shrink-0 mt-0.5" /> : <AlertTriangle size={15} className="shrink-0 mt-0.5" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="border border-border p-10 text-center space-y-2">
          <Receipt size={26} className="text-muted-foreground mx-auto" />
          <p className="font-mono-tech text-xs text-muted-foreground">NO PAYMENT RECORDS</p>
          <p className="text-sm text-muted-foreground">
            {filter === 'pending_review'
              ? 'در حال حاضر رسید جدیدی در صف بررسی نیست.'
              : 'سفارشی مطابق فیلتر انتخابی یافت نشد.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((order) => {
            const canonicalStatus = normalizeOrderStatus(order.status);
            const isAwaitingApproval = canonicalStatus === 'awaiting_admin_confirmation';
            const isClosedOrder = isClosed(order);
            const isPaid = order.paymentStatus === 'paid';
            const isBusy = busyId === order.id;
            const draft = getDraft(order.id);
            const sla = computeSlaState(order);

            return (
              <div key={order.id} className="border border-border bg-card/20 p-4 grid lg:grid-cols-12 gap-4">
                {/* Private Receipt Viewer */}
                <div className="lg:col-span-4 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-mono-tech text-muted-foreground">
                    <span>تصویر رسید (خصوصی)</span>
                    {order.receiptReceivedAt && (
                      <span>{new Date(order.receiptReceivedAt).toLocaleString('fa-IR')}</span>
                    )}
                  </div>
                  <SecureReceiptPreview
                    orderId={order.id}
                    hasReceipt={order.hasReceipt}
                    onZoom={(url) => setZoomUrl(url)}
                  />
                  {order.telegramChatId ? (
                    <div className="space-y-1.5">
                      <div className="text-[11px] text-green-400 flex items-center gap-1.5">
                        <Send size={12} />
                        <span>
                          متصل به بات تلگرام{' '}
                          {order.telegramUsername ? `(@${order.telegramUsername})` : `(شناسه ${order.telegramUserId})`}
                        </span>
                      </div>
                      {!isAwaitingApproval && !isClosedOrder && !isPaid && (() => {
                        const tgs = tgStatuses[order.id];
                        const stateKey = tgs?.state || 'pending';
                        const meta = TG_STATE_META[stateKey] || TG_STATE_META.pending;
                        return (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`text-[10px] font-mono-tech px-2 py-0.5 border ${meta.cls}`}
                              title={tgs?.lastError ? `کد خطا: ${tgs.lastError}` : undefined}
                            >
                              {meta.label}
                            </span>
                            {['awaiting_payment', 'payment_rejected'].includes(canonicalStatus) && (
                              <button
                                type="button"
                                disabled={resendPayBusyId === order.id}
                                onClick={() => handleResendPaymentRequest(order)}
                                className="h-7 px-2 border border-amber-400/60 text-amber-300 text-[10px] font-bold hover:bg-amber-500/10 inline-flex items-center gap-1 disabled:opacity-40"
                              >
                                {resendPayBusyId === order.id ? <Loader2 size={11} className="animate-spin" /> : <Send size={11} />}
                                ارسال مجدد پیام پرداخت
                              </button>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  ) : (
                    <div className="text-[11px] text-muted-foreground">
                      مشتری هنوز از طریق لینک بات تلگرام متصل نشده است (پیام پرداخت پس از اتصال ارسال می‌شود)
                    </div>
                  )}
                </div>

                {/* Order & Payment Review Details */}
                <div className="lg:col-span-8 flex flex-col justify-between gap-3">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono-tech text-sm font-bold text-nova border border-nova px-2 py-0.5" dir="ltr">
                        {order.orderCode}
                      </span>
                      <span className="font-bold text-sm">{order.customerName}</span>
                      <span className={`text-[10px] font-mono-tech px-2 py-0.5 border ${PAYMENT_COLORS[order.paymentStatus] || 'border-border'}`}>
                        {PAYMENT_LABELS[order.paymentStatus] || order.paymentStatus}
                      </span>
                      <span className="text-[10px] font-mono-tech px-2 py-0.5 border border-border text-muted-foreground">
                        وضعیت: {STATUS_LABELS[canonicalStatus] || STATUS_LABELS[order.status] || order.status}
                      </span>
                      {sla && (
                        <span
                          className={`text-[10px] font-mono-tech px-2 py-0.5 border ${
                            sla.level === 'overdue'
                              ? 'border-sport text-sport bg-sport/10 font-bold'
                              : sla.level === 'warning'
                                ? 'border-amber-400 text-amber-300 bg-amber-500/10'
                                : 'border-green-500/40 text-green-400'
                          }`}
                        >
                          {sla.label}
                        </span>
                      )}
                    </div>

                    <div className="grid sm:grid-cols-3 gap-2 text-xs bg-background/50 border border-border/60 p-3">
                      <div>
                        <span className="text-muted-foreground block text-[10px]">مبلغ قابل پرداخت</span>
                        <span className="font-mono-tech font-bold text-nova">{formatPrice(order.total)}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground block text-[10px]">شماره تماس مشتری</span>
                        <span className="font-mono-tech" dir="ltr">{order.phone}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground block text-[10px]">زمان ثبت سفارش</span>
                        <span className="font-mono-tech">
                          {order.createdAt ? new Date(order.createdAt).toLocaleString('fa-IR') : '—'}
                        </span>
                      </div>
                    </div>

                    {order.itemsSummary && (
                      <div className="text-xs text-muted-foreground">اقلام: {order.itemsSummary}</div>
                    )}

                    <ReceiptProofAnalysis order={order} />

                    {(order.paymentRef || order.paymentAdminNote || order.paymentReviewedAt || order.paymentVerificationMethod) && (
                      <div className="text-xs border border-border/60 bg-card/40 p-2.5 space-y-1">
                        {order.paymentRef && (
                          <div>شماره پیگیری بانکی: <span className="font-mono-tech text-green-400" dir="ltr">{order.paymentRef}</span></div>
                        )}
                        {order.paymentVerificationMethod && (
                          <div className="text-[11px] text-ghost inline-flex items-center gap-1">
                            <ShieldCheck size={12} className="text-green-400" />
                            روش تأیید: {VERIFICATION_METHOD_LABELS[order.paymentVerificationMethod] || order.paymentVerificationMethod}
                            {order.paymentVerifiedByUid ? ` · UID: ${order.paymentVerifiedByUid}` : ''}
                          </div>
                        )}
                        {order.paymentAdminNote && (
                          <div>یادداشت بررسی مدیر: <span className="text-ghost">{order.paymentAdminNote}</span></div>
                        )}
                        {order.paymentReviewedAt && (
                          <div className="text-[11px] text-muted-foreground">
                            زمان بررسی: {new Date(order.paymentReviewedAt).toLocaleString('fa-IR')} ({order.paymentReviewedBy || 'مدیر فروشگاه'})
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Approve / Reject Controls */}
                  {isAwaitingApproval ? (
                    <div className="border-t border-border pt-3 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className="text-amber-300">
                          این درخواست هنوز در انتظار تأیید موجودی است و شماره کارت برای مشتری ارسال نشده است.
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (diagOpenId === order.id) {
                                setDiagOpenId('');
                              } else {
                                void loadApproveDiagnostic(order.id, diagLastFailures[order.id]?.traceId || '');
                              }
                            }}
                            className="h-9 px-2.5 border border-amber-500/50 text-amber-300 hover:bg-amber-500/10 inline-flex items-center gap-1"
                            title="بررسی فقط‌خواندنی مجوزهای تأیید سفارش"
                          >
                            {diagBusyId === order.id ? <Loader2 size={13} className="animate-spin" /> : <Activity size={13} />}
                            بررسی مجوز
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={async () => {
                              if (busyId) return;
                              setBusyId(order.id);
                              setFeedback(null);
                              try {
                                const res = await ordersService.approveOrderRequest(order.id);
                                const st = res.state || (res.customerNotified ? 'sent' : res.customerLinked ? 'failed' : 'customer_not_linked');
                                setFeedback({
                                  ok: st !== 'failed',
                                  text:
                                    st === 'sent'
                                      ? `موجودی سفارش ${order.orderCode} تأیید شد و پیام درخواست پرداخت به تلگرام مشتری ارسال گردید.`
                                      : st === 'failed'
                                        ? `موجودی سفارش ${order.orderCode} تأیید شد اما ارسال پیام تلگرام ناموفق بود${res.customerErrorMessageFa ? `: ${res.customerErrorMessageFa}` : '.'}`
                                        : `موجودی سفارش ${order.orderCode} تأیید شد (مشتری هنوز به بات تلگرام متصل نشده است؛ به محض زدن Start پیام پرداخت ارسال می‌شود).`,
                                });
                                await onReload?.();
                                const freshTg = await telegramService.getOrdersTelegramStatus([order.id]).catch(() => null);
                                if (freshTg?.ok && freshTg?.statuses) {
                                  setTgStatuses((prev) => ({ ...prev, ...freshTg.statuses }));
                                }
                              } catch (err) {
                                setFeedback({ ok: false, text: err?.message || 'خطا در تأیید موجودی.' });
                              } finally {
                                setBusyId('');
                              }
                            }}
                            className="h-9 px-3.5 bg-green-600 hover:bg-green-500 text-white font-bold inline-flex items-center gap-1.5 disabled:opacity-40"
                          >
                            {isBusy ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
                            تأیید موجودی و ارسال شماره کارت
                          </button>
                        </div>
                      </div>
                      {diagOpenId === order.id && (
                        <ApproveDiagnosticPanel
                          orderCode={order.orderCode}
                          loading={diagBusyId === order.id}
                          error={diagErrors[order.id] || ''}
                          report={diagResults[order.id] || null}
                          lastFailure={diagLastFailures[order.id] || null}
                          onRefresh={() => loadApproveDiagnostic(order.id, diagLastFailures[order.id]?.traceId || '')}
                          onClose={() => setDiagOpenId('')}
                        />
                      )}
                    </div>
                  ) : !isPaid && !isClosedOrder ? (
                    <div className="border-t border-border pt-3 space-y-2.5">
                      <div className="grid sm:grid-cols-3 gap-2">
                        <input
                          value={draft.paymentRef}
                          onChange={(e) => setDraftField(order.id, 'paymentRef', e.target.value)}
                          placeholder="شماره پیگیری بانکی / ارجاع (الزامی، حداقل ۴ کاراکتر)"
                          className="h-10 bg-background border border-border px-2.5 text-xs focus:border-nova outline-none"
                          dir="ltr"
                        />
                        <select
                          value={draft.verificationMethod}
                          onChange={(e) => setDraftField(order.id, 'verificationMethod', e.target.value)}
                          className="h-10 bg-background border border-border px-2 text-xs focus:border-nova outline-none"
                        >
                          <option value="manual_bank_account_check">بررسی دستی حساب بانکی</option>
                          <option value="bank_statement_reconciliation">تطبیق صورت‌حساب بانکی</option>
                        </select>
                        <input
                          value={draft.adminNote}
                          onChange={(e) => setDraftField(order.id, 'adminNote', e.target.value)}
                          placeholder="یادداشت داخلی مدیریت (اختیاری)"
                          className="h-10 bg-background border border-border px-2.5 text-xs focus:border-nova outline-none"
                        />
                      </div>

                      <label className="flex items-start gap-2 text-[11px] text-amber-200 border border-amber-400/30 bg-amber-500/5 p-2.5 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={draft.bankCreditVerified === true}
                          onChange={(e) => setDraftField(order.id, 'bankCreditVerified', e.target.checked)}
                          className="mt-0.5 accent-green-500"
                        />
                        <span>
                          تأیید می‌کنم که واریز واقعی مبلغ این سفارش را شخصاً در حساب بانکی فروشگاه مشاهده و با شماره پیگیری بالا تطبیق داده‌ام (تصویر رسید به تنهایی اثبات پرداخت نیست).
                        </span>
                      </label>

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={isBusy || !draft.bankCreditVerified || normalizeRefPreview(draft.paymentRef).length < 4}
                          onClick={() => handleApprove(order)}
                          className="h-10 px-4 bg-green-600 hover:bg-green-500 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-40"
                        >
                          {isBusy ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                          تأیید نهایی پس از بررسی حساب بانکی
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setRejectOpenId(rejectOpenId === order.id ? '' : order.id);
                            setRejectReason('');
                          }}
                          className="h-10 px-4 border border-sport text-sport hover:bg-sport/10 text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-40"
                        >
                          <XCircle size={14} /> رد رسید
                        </button>
                      </div>

                      {rejectOpenId === order.id && (
                        <div className="border border-sport/40 bg-sport/5 p-3 space-y-2">
                          <div className="text-xs font-bold text-sport">
                            دلیل رد رسید سفارش {order.orderCode} (برای مشتری ارسال می‌شود):
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <input
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder="مثلاً: مبلغ واریزی با مبلغ سفارش مطابقت ندارد یا تصویر ناخوانا است"
                              className="flex-1 min-w-[220px] h-10 bg-background border border-border px-2.5 text-xs focus:border-sport outline-none"
                            />
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleReject(order)}
                              className="h-10 px-4 bg-sport text-white text-xs font-bold"
                            >
                              {isBusy ? 'در حال ثبت...' : 'ثبت رد رسید و ارسال به مشتری'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="border-t border-border pt-2 text-xs text-muted-foreground flex items-center gap-1.5">
                      <Eye size={14} className="text-nova" />
                      {isPaid
                        ? `پرداخت این سفارش در تاریخ ${order.paidAt ? new Date(order.paidAt).toLocaleString('fa-IR') : '—'} تأیید شده است.`
                        : 'این سفارش رد، لغو یا منقضی شده و قابل تأیید پرداخت نیست.'}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Fullscreen Receipt Lightbox */}
      {zoomUrl && (
        <div
          className="fixed inset-0 z-[100] bg-black/90 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setZoomUrl('')}
        >
          <button
            type="button"
            onClick={() => setZoomUrl('')}
            className="absolute top-4 left-4 w-10 h-10 border border-border bg-background/80 grid place-items-center text-ghost hover:border-nova"
            aria-label="بستن"
          >
            <X size={20} />
          </button>
          <img
            src={zoomUrl}
            alt="رسید پرداخت در اندازه کامل"
            className="max-w-full max-h-[90vh] object-contain border border-border"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}
