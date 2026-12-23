import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Wallet,
  ShoppingBag,
  Receipt,
  Package,
  AlertTriangle,
  RefreshCw,
  Clock,
  Truck,
  CheckCircle2,
  XCircle,
  CreditCard,
} from 'lucide-react';
import { STATUS_LABELS, PAYMENT_LABELS, formatPrice, normalizeOrderStatus } from '@/lib/brand';
import { useAuth } from '@/lib/AuthContext';
import { ordersService } from '@/services/orders';

const TERMINAL_STATUSES = new Set(['rejected', 'cancelled', 'expired']);
const SHIPPING_ACTIVE_STATUSES = new Set(['ready_for_shipping', 'paid', 'handed_to_carrier', 'in_transit']);
const PAYMENT_PENDING_STATUSES = new Set(['awaiting_payment', 'payment_under_review', 'payment_rejected']);

const TIME_RANGES = [
  { key: 'today', label: 'امروز' },
  { key: '7d', label: '۷ روز اخیر' },
  { key: '30d', label: '۳۰ روز اخیر' },
  { key: 'all', label: 'همه زمان‌ها' },
];

function extractOrderTimeMs(order) {
  const raw = order?.createdAt ?? order?.created_at ?? order?.updatedAt;
  if (!raw) return null;
  if (typeof raw === 'number') return raw;
  if (typeof raw?.toDate === 'function') {
    const d = raw.toDate();
    return Number.isNaN(d.getTime()) ? null : d.getTime();
  }
  if (typeof raw?.seconds === 'number') return raw.seconds * 1000;
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function getRangeCutoffMs(rangeKey) {
  const now = new Date();
  if (rangeKey === 'today') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return start.getTime();
  }
  if (rangeKey === '7d') {
    return now.getTime() - 7 * 24 * 60 * 60 * 1000;
  }
  if (rangeKey === '30d') {
    return now.getTime() - 30 * 24 * 60 * 60 * 1000;
  }
  return null;
}

export default function StatsPanel() {
  const { firestoreAuthReady } = useAuth();
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [range, setRange] = useState('all');

  const load = useCallback(async () => {
    if (!firestoreAuthReady) {
      setOrders([]);
      setError('برای نمایش آمار فروش، ابتدا اتصال مدیریتی Firestore را از راهنمای بالای صفحه فعال کنید.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const list = await ordersService.getAllOrdersAdmin();
      setOrders(list || []);
    } catch (err) {
      setOrders([]);
      setError(err?.message || 'خطا در دریافت آمار سفارش‌ها از Firestore.');
    } finally {
      setLoading(false);
    }
  }, [firestoreAuthReady]);

  useEffect(() => {
    load();
  }, [load]);

  const filteredOrders = useMemo(() => {
    const cutoff = getRangeCutoffMs(range);
    if (cutoff === null) return orders;
    return orders.filter((o) => {
      const ms = extractOrderTimeMs(o);
      return ms !== null && ms >= cutoff;
    });
  }, [orders, range]);

  const stats = useMemo(() => {
    const statusMap = new Map();
    const paymentMap = new Map();
    const productQtyMap = new Map();

    let paidRevenue = 0;
    let paidCount = 0;
    let unpaidActiveSum = 0;
    let awaitingConfirmCount = 0;
    let awaitingPaymentCount = 0;
    let readyOrTransitCount = 0;
    let deliveredCount = 0;
    let terminalCount = 0;

    for (const o of filteredOrders) {
      const st = normalizeOrderStatus(o.status);
      const isTerminal = TERMINAL_STATUSES.has(st);
      const ps = o.paymentStatus || 'unpaid';
      const tot = Number(o.total || 0);

      if (st === 'awaiting_admin_confirmation') awaitingConfirmCount += 1;
      if (PAYMENT_PENDING_STATUSES.has(st)) awaitingPaymentCount += 1;
      if (SHIPPING_ACTIVE_STATUSES.has(st)) readyOrTransitCount += 1;
      if (st === 'delivered') deliveredCount += 1;
      if (isTerminal) terminalCount += 1;

      if (ps === 'paid') {
        paidRevenue += tot;
        paidCount += 1;
      } else if (!isTerminal && ps !== 'refunded') {
        unpaidActiveSum += tot;
      }

      const sEntry = statusMap.get(st) || { status: st, count: 0, sum_total: 0 };
      sEntry.count += 1;
      sEntry.sum_total += tot;
      statusMap.set(st, sEntry);

      const pEntry = paymentMap.get(ps) || { payment_status: ps, count: 0, sum_total: 0 };
      pEntry.count += 1;
      pEntry.sum_total += tot;
      paymentMap.set(ps, pEntry);

      if (!isTerminal && Array.isArray(o.items)) {
        for (const it of o.items) {
          const name = it.productName || it.productCode || 'محصول';
          productQtyMap.set(name, (productQtyMap.get(name) || 0) + Number(it.quantity || 0));
        }
      }
    }

    const byStatus = Array.from(statusMap.values()).sort((a, b) => b.count - a.count);
    const byPayment = Array.from(paymentMap.values()).sort((a, b) => b.count - a.count);
    const top = Array.from(productQtyMap.entries())
      .map(([product_name, sum_quantity]) => ({ product_name, sum_quantity }))
      .sort((a, b) => b.sum_quantity - a.sum_quantity)
      .slice(0, 5);

    const avgPaid = paidCount ? Math.round(paidRevenue / paidCount) : 0;
    const maxQty = Math.max(1, ...top.map((t) => t.sum_quantity || 0));

    return {
      count: filteredOrders.length,
      paidRevenue,
      paidCount,
      unpaidActiveSum,
      awaitingConfirmCount,
      awaitingPaymentCount,
      readyOrTransitCount,
      deliveredCount,
      terminalCount,
      avgPaid,
      byStatus,
      byPayment,
      top,
      maxQty,
    };
  }, [filteredOrders]);

  if (loading) {
    return (
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-28 bg-card animate-pulse" />)}
      </div>
    );
  }

  if (error) {
    return (
      <div className="border border-sport/40 bg-card/40 p-6 text-center space-y-3">
        <AlertTriangle size={22} className="text-sport mx-auto" />
        <p className="text-sm text-ghost">{error}</p>
        <button
          type="button"
          onClick={load}
          className="h-10 px-4 border border-nova text-nova text-xs font-bold inline-flex items-center gap-2"
        >
          <RefreshCw size={14} /> تلاش مجدد
        </button>
      </div>
    );
  }

  const activeRangeLabel = TIME_RANGES.find((r) => r.key === range)?.label || 'همه زمان‌ها';

  return (
    <div className="space-y-6">
      {/* Time-range filter bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex flex-wrap items-center gap-2">
          {TIME_RANGES.map((opt) => {
            const active = range === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => setRange(opt.key)}
                className={`h-9 px-3.5 text-xs font-bold border transition-colors ${
                  active
                    ? 'border-nova bg-nova text-white'
                    : 'border-border text-muted-foreground hover:border-nova hover:text-ghost'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
          <span>
            بازه فعال: <strong className="text-ghost">{activeRangeLabel}</strong> ({stats.count.toLocaleString('fa-IR')} سفارش)
          </span>
          <button
            type="button"
            onClick={load}
            className="h-9 px-3 border border-border text-ghost hover:border-nova hover:text-nova inline-flex items-center gap-1.5 transition-colors"
            title="بروزرسانی آمار"
          >
            <RefreshCw size={13} />
            <span>بروزرسانی</span>
          </button>
        </div>
      </div>

      {/* Primary KPIs */}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat
          icon={<Wallet size={16} className="text-nova" />}
          label="فروش پرداخت‌شده"
          value={formatPrice(stats.paidRevenue)}
          hint={`${stats.paidCount.toLocaleString('fa-IR')} سفارش تسویه‌شده`}
        />
        <Stat
          icon={<ShoppingBag size={16} className="text-ghost" />}
          label="کل سفارش‌ها"
          value={stats.count.toLocaleString('fa-IR')}
          hint={`میانگین سبد پرداخت‌شده: ${formatPrice(stats.avgPaid)}`}
        />
        <Stat
          icon={<Clock size={16} className="text-amber-400" />}
          label="در انتظار تأیید موجودی"
          value={stats.awaitingConfirmCount.toLocaleString('fa-IR')}
          hint="نیازمند بررسی اولیه مدیر"
        />
        <Stat
          icon={<Truck size={16} className="text-nova" />}
          label="آماده ارسال / در مسیر"
          value={stats.readyOrTransitCount.toLocaleString('fa-IR')}
          hint="سفارش‌های تأیید و در حال ارسال"
        />
      </div>

      {/* Secondary workflow KPIs */}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <MiniStat
          icon={<CreditCard size={14} className="text-amber-300" />}
          label="در انتظار واریز و بررسی رسید"
          value={stats.awaitingPaymentCount.toLocaleString('fa-IR')}
        />
        <MiniStat
          icon={<CheckCircle2 size={14} className="text-green-400" />}
          label="تحویل‌شده به مشتری"
          value={stats.deliveredCount.toLocaleString('fa-IR')}
        />
        <MiniStat
          icon={<XCircle size={14} className="text-sport" />}
          label="رد / لغو / منقضی"
          value={stats.terminalCount.toLocaleString('fa-IR')}
        />
        <MiniStat
          icon={<Receipt size={14} className="text-nova" />}
          label="مبلغ فعال در انتظار پرداخت"
          value={formatPrice(stats.unpaidActiveSum)}
        />
      </div>

      <div className="grid lg:grid-cols-2 gap-4">
        <div className="border border-border bg-card/40 p-5">
          <h3 className="text-xs font-bold text-muted-foreground mb-4">تفکیک مراحل سفارش</h3>
          <div className="space-y-3">
            {stats.byStatus.length === 0 && <p className="text-sm text-muted-foreground">سفارشی در این بازه ثبت نشده است.</p>}
            {stats.byStatus.map((r) => (
              <Bar
                key={r.status}
                label={STATUS_LABELS[r.status] || r.status}
                value={r.count}
                total={stats.count}
                extra={`${r.count.toLocaleString('fa-IR')} سفارش · ${formatPrice(r.sum_total)}`}
              />
            ))}
          </div>
        </div>

        <div className="border border-border bg-card/40 p-5">
          <h3 className="text-xs font-bold text-muted-foreground mb-4">وضعیت پرداخت</h3>
          <div className="space-y-3">
            {stats.byPayment.length === 0 && <p className="text-sm text-muted-foreground">سفارشی در این بازه ثبت نشده است.</p>}
            {stats.byPayment.map((r) => (
              <Bar
                key={r.payment_status}
                label={PAYMENT_LABELS[r.payment_status] || 'نامشخص'}
                value={r.count}
                total={stats.count}
                extra={`${r.count.toLocaleString('fa-IR')} سفارش · ${formatPrice(r.sum_total)}`}
              />
            ))}
          </div>
          <div className="mt-4 pt-4 border-t border-border text-xs space-y-1.5 tabular-nums">
            <div className="flex justify-between">
              <span className="text-muted-foreground">دریافت‌شده قطعی</span>
              <span className="text-green-400 font-bold">{formatPrice(stats.paidRevenue)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">در انتظار پرداخت (بدون لغو و رد)</span>
              <span className="text-sport font-bold">{formatPrice(stats.unpaidActiveSum)}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="border border-border bg-card/40 p-5">
        <div className="flex items-center gap-2 mb-4">
          <Package size={14} className="text-nova" />
          <h3 className="text-xs font-bold text-muted-foreground">پرفروش‌ترین محصولات</h3>
        </div>
        {stats.top.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            هنوز داده‌ای برای فروش محصولات در این بازه ثبت نشده است.
          </p>
        ) : (
          <div className="space-y-3">
            {stats.top.map((t) => (
              <Bar
                key={t.product_name}
                label={t.product_name}
                value={t.sum_quantity || 0}
                total={stats.maxQty}
                extra={`${(t.sum_quantity || 0).toLocaleString('fa-IR')} عدد`}
              />
            ))}
          </div>
        )}
      </div>

      <p className="text-[11px] text-muted-foreground leading-relaxed">
        «فروش پرداخت‌شده» فقط شامل سفارش‌هایی است که وضعیت پرداخت آن‌ها به «پرداخت‌شده» تغییر کرده است. سفارش‌های ردشده، لغوشده و منقضی از مبلغ فعال در انتظار پرداخت و فهرست پرفروش‌ترین محصولات کنار گذاشته می‌شوند.
      </p>
    </div>
  );
}

function Stat({ icon, label, value, hint }) {
  return (
    <div className="border border-border bg-card/40 p-4">
      <div className="flex items-center gap-2 mb-2">
        {icon}
        <span className="text-[11px] font-bold text-muted-foreground">{label}</span>
      </div>
      <div className="font-display text-xl tabular-nums">{value}</div>
      {hint && <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">{hint}</div>}
    </div>
  );
}

function MiniStat({ icon, label, value }) {
  return (
    <div className="border border-border bg-card/30 px-4 py-3 flex items-center justify-between gap-2">
      <div className="flex items-center gap-2 min-w-0">
        {icon}
        <span className="text-[11px] text-muted-foreground truncate">{label}</span>
      </div>
      <span className="text-sm font-bold text-ghost shrink-0 tabular-nums">{value}</span>
    </div>
  );
}

function Bar({ label, value, total, extra }) {
  const pct = total ? Math.min(100, Math.round((value / total) * 100)) : 0;
  return (
    <div>
      <div className="flex justify-between gap-2 text-xs mb-1">
        <span className="text-ghost truncate">{label}</span>
        <span className="text-muted-foreground shrink-0 tabular-nums">{extra ?? value}</span>
      </div>
      <div className="h-1.5 bg-background border border-border overflow-hidden">
        <div className="h-full bg-nova transition-all duration-300" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}