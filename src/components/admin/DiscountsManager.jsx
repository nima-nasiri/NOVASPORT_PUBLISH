import { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2, RefreshCw, AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { formatPrice, toAsciiDigits } from '@/lib/brand';
import { parseTomanInput } from '@/lib/currency';
import { useAuth } from '@/lib/AuthContext';
import { discountsService } from '@/services/discounts';
import TomanInput from '@/components/ui/TomanInput';

function friendlyError(err) {
  const raw = String(err?.message || err || '').trim();
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.path || parsed.operationType)) {
        const op = String(parsed.operationType || 'unknown').toUpperCase();
        const path = String(parsed.path || 'unknown');
        const inner = String(parsed.error || '');
        if (inner.includes('permission-denied') || inner.includes('Missing or insufficient permissions')) {
          return `خطای دسترسی Firestore (403 PERMISSION_DENIED) — عملیات: ${op} | مسیر: ${path}`;
        }
        return `خطای Firestore — عملیات: ${op} | مسیر: ${path}${inner ? ` (${inner})` : ''}`;
      }
    } catch {
      // fall through
    }
  }
  return raw || 'خطا در ارتباط با سرور.';
}

function getDiscountState(c) {
  const now = Date.now();
  if (!c.active) return { label: 'غیرفعال', cls: 'border-border text-muted-foreground' };
  if (c.startAt && Date.parse(c.startAt) > now) return { label: 'در انتظار شروع', cls: 'border-yellow-500/50 text-yellow-400' };
  if (c.expiresAt && Date.parse(c.expiresAt) < now) return { label: 'منقضی‌شده', cls: 'border-sport/50 text-sport' };
  if (c.usageLimit > 0 && c.usageCount >= c.usageLimit) return { label: 'تکمیل ظرفیت', cls: 'border-sport/50 text-sport' };
  return { label: 'فعال', cls: 'border-green-500 text-green-400' };
}

export default function DiscountsManager() {
  const { firestoreAuthReady } = useAuth();
  const [codes, setCodes] = useState([]);
  const [form, setForm] = useState({
    code: '',
    percent: '',
    min_total: '',
    usage_limit: '',
    start_at: '',
    expires_at: '',
    note: '',
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [busyCode, setBusyCode] = useState('');
  const [confirmDeleteCode, setConfirmDeleteCode] = useState('');
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    if (!firestoreAuthReady) {
      setCodes([]);
      setLoadError('برای مدیریت کدهای تخفیف، ابتدا اتصال مدیریتی Firestore را از راهنمای بالای صفحه فعال کنید.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const list = await discountsService.getAllDiscountCodesAdmin();
      setCodes(list || []);
    } catch (err) {
      setCodes([]);
      setLoadError(friendlyError(err));
    } finally {
      setLoading(false);
    }
  }, [firestoreAuthReady]);

  useEffect(() => {
    load();
  }, [load]);

  const add = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setMsg(null);
    try {
      const parsedMin = parseTomanInput(form.min_total, {
        allowEmpty: true,
        allowZero: true,
        fieldLabel: 'حداقل مبلغ سبد',
      });
      if (!parsedMin.ok) {
        setMsg({ ok: false, text: parsedMin.error });
        setSaving(false);
        return;
      }
      await discountsService.createDiscountCode({
        code: form.code,
        percent: Number(form.percent),
        minTotal: parsedMin.value ?? 0,
        usageLimit: Number(form.usage_limit) || 0,
        startAt: form.start_at ? new Date(form.start_at).toISOString() : null,
        expiresAt: form.expires_at ? new Date(form.expires_at).toISOString() : null,
        note: form.note,
        active: true,
      });
      setForm({
        code: '',
        percent: '',
        min_total: '',
        usage_limit: '',
        start_at: '',
        expires_at: '',
        note: '',
      });
      setMsg({ ok: true, text: 'کد تخفیف با موفقیت در Firestore ثبت شد.' });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (c) => {
    setBusyCode(c.code);
    setMsg(null);
    try {
      await discountsService.toggleDiscountCode(c.code, !c.active);
      await load();
    } catch (err) {
      setMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyCode('');
    }
  };

  const confirmDelete = async (c) => {
    setBusyCode(c.code);
    setMsg(null);
    try {
      await discountsService.deleteDiscountCode(c.code);
      setConfirmDeleteCode('');
      setMsg({ ok: true, text: `کد تخفیف «${c.code}» حذف شد.` });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyCode('');
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={add} className="border border-border bg-card/40 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-fa-display text-lg">کد تخفیف جدید</h3>
          <span className="font-mono-tech text-[10px] text-muted-foreground">
            یادداشت مدیر ایزوله است و هرگز به مشتری نمایش داده نمی‌شود
          </span>
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">کد *</label>
            <input
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
              placeholder="NOVA20"
              dir="ltr"
              className="w-full mt-1.5 h-11 bg-background border border-border px-3 text-sm font-mono-tech focus:border-nova outline-none"
            />
          </div>
          <div>
            <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">درصد تخفیف (۱ تا ۹۰) *</label>
            <input
              value={form.percent}
              onChange={(e) => setForm({ ...form, percent: toAsciiDigits(e.target.value).replace(/\D/g, '') })}
              inputMode="numeric"
              placeholder="20"
              className="w-full mt-1.5 h-11 bg-background border border-border px-3 text-sm focus:border-nova outline-none"
            />
          </div>
          <TomanInput
            label="حداقل مبلغ سبد (تومان)"
            fieldLabel="حداقل مبلغ سبد"
            value={form.min_total}
            onChange={(val) => setForm({ ...form, min_total: val })}
            placeholder="مثلاً 1,500,000"
            allowEmpty
            allowZero
            showPreview
            inputClassName="w-full mt-1.5 h-11 bg-background border border-border px-3 text-sm font-mono-tech text-ghost focus:border-nova outline-none"
          />
          <div>
            <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">سقف تعداد استفاده</label>
            <input
              value={form.usage_limit}
              onChange={(e) => setForm({ ...form, usage_limit: toAsciiDigits(e.target.value).replace(/\D/g, '') })}
              inputMode="numeric"
              placeholder="0 = نامحدود"
              className="w-full mt-1.5 h-11 bg-background border border-border px-3 text-sm focus:border-nova outline-none"
            />
          </div>
        </div>

        <div className="grid sm:grid-cols-3 gap-3">
          <div>
            <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">تاریخ شروع (اختیاری)</label>
            <input
              type="datetime-local"
              value={form.start_at}
              onChange={(e) => setForm({ ...form, start_at: e.target.value })}
              className="w-full mt-1.5 h-11 bg-background border border-border px-3 text-xs focus:border-nova outline-none"
              dir="ltr"
            />
          </div>
          <div>
            <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">تاریخ انقضا (اختیاری)</label>
            <input
              type="datetime-local"
              value={form.expires_at}
              onChange={(e) => setForm({ ...form, expires_at: e.target.value })}
              className="w-full mt-1.5 h-11 bg-background border border-border px-3 text-xs focus:border-nova outline-none"
              dir="ltr"
            />
          </div>
          <div>
            <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">یادداشت داخلی مدیر (محرمانه)</label>
            <input
              value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
              placeholder="مثلاً: کمپین اینستاگرام"
              className="w-full mt-1.5 h-11 bg-background border border-border px-3 text-sm focus:border-nova outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={saving}
            className="h-11 px-6 bg-nova text-white font-bold flex items-center justify-center gap-2 hover:scale-[1.02] transition-transform disabled:opacity-40"
          >
            {saving ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />} افزودن کد تخفیف
          </button>
          {msg && (
            <span className={`text-xs flex items-center gap-1.5 ${msg.ok ? 'text-green-400' : 'text-sport'}`}>
              {msg.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />} {msg.text}
            </span>
          )}
        </div>
      </form>

      {loading ? (
        <div className="space-y-3">
          {Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-14 bg-card animate-pulse" />)}
        </div>
      ) : loadError ? (
        <div className="border border-sport/40 bg-card/40 p-6 text-center space-y-3">
          <AlertTriangle size={22} className="text-sport mx-auto" />
          <p className="text-sm text-ghost">{loadError}</p>
          <button
            type="button"
            onClick={load}
            className="h-10 px-4 border border-nova text-nova text-xs font-bold inline-flex items-center gap-2"
          >
            <RefreshCw size={14} /> تلاش مجدد
          </button>
        </div>
      ) : codes.length === 0 ? (
        <div className="text-center py-16 border border-border bg-card/40">
          <p className="font-mono-tech text-sm text-muted-foreground">NO DISCOUNT CODES</p>
          <p className="text-xs text-muted-foreground mt-2">هنوز کد تخفیفی در Firestore ثبت نشده است.</p>
        </div>
      ) : (
        <div className="border border-border overflow-x-auto">
          <table className="w-full min-w-[680px] text-sm">
            <thead>
              <tr className="text-muted-foreground text-xs">
                <th className="text-right p-3 border-b border-border">کد</th>
                <th className="text-right p-3 border-b border-border">تخفیف</th>
                <th className="text-right p-3 border-b border-border">حداقل مبلغ</th>
                <th className="text-right p-3 border-b border-border">استفاده</th>
                <th className="text-right p-3 border-b border-border">بازه اعتبار</th>
                <th className="text-right p-3 border-b border-border">یادداشت داخلی</th>
                <th className="text-right p-3 border-b border-border">وضعیت</th>
                <th className="p-3 border-b border-border" />
              </tr>
            </thead>
            <tbody>
              {codes.map((c) => {
                const st = getDiscountState(c);
                return (
                  <tr key={c.code} className="border-b border-border last:border-0">
                    <td className="p-3 font-mono-tech text-nova font-bold" dir="ltr">{c.code}</td>
                    <td className="p-3">{c.percent}٪</td>
                    <td className="p-3 text-muted-foreground">{c.minTotal ? formatPrice(c.minTotal) : '—'}</td>
                    <td className="p-3 font-mono-tech text-xs">
                      {c.usageCount} / {c.usageLimit > 0 ? c.usageLimit : '∞'}
                    </td>
                    <td className="p-3 text-[11px] text-muted-foreground">
                      {c.startAt || c.expiresAt ? (
                        <div className="space-y-0.5">
                          {c.startAt && <div>از: {new Date(c.startAt).toLocaleDateString('fa-IR')}</div>}
                          {c.expiresAt && <div>تا: {new Date(c.expiresAt).toLocaleDateString('fa-IR')}</div>}
                        </div>
                      ) : 'نامحدود'}
                    </td>
                    <td className="p-3 text-xs text-muted-foreground max-w-[180px] truncate" title={c.note || ''}>
                      {c.note || '—'}
                    </td>
                    <td className="p-3">
                      <button
                        type="button"
                        disabled={busyCode === c.code}
                        onClick={() => toggle(c)}
                        className={`px-2 py-1 text-[11px] border ${st.cls} disabled:opacity-40`}
                      >
                        {st.label}
                      </button>
                    </td>
                    <td className="p-3 text-left">
                      {confirmDeleteCode === c.code ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyCode === c.code}
                            onClick={() => confirmDelete(c)}
                            className="px-2 py-1 bg-sport text-white text-[11px] font-bold"
                          >
                            حذف شود
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteCode('')}
                            className="px-2 py-1 border border-border text-[11px]"
                          >
                            انصراف
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteCode(c.code)}
                          className="text-muted-foreground hover:text-sport"
                          aria-label="حذف"
                        >
                          <Trash2 size={16} />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}