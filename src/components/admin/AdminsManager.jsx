import { useCallback, useEffect, useState } from 'react';
import {
  Users,
  UserPlus,
  ShieldCheck,
  ShieldOff,
  AlertTriangle,
  ExternalLink,
  Copy,
  Check,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { adminsService } from '@/services/admins';

const FIREBASE_PROJECT_ID = 'vibrant-abbey-41w5c';
const FIRESTORE_DB_ID = 'ai-studio-novasportstore-225c8eaf-d315-4482-a89c-406c252ccefb';
const FIREBASE_AUTH_USERS_URL = `https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/authentication/users`;
const FIREBASE_ADMINS_COL_URL = `https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/firestore/databases/${FIRESTORE_DB_ID}/data/~2Fadmins`;

export default function AdminsManager() {
  const [loading, setLoading] = useState(true);
  const [admins, setAdmins] = useState([]);
  const [activeCount, setActiveCount] = useState(0);
  const [callerUid, setCallerUid] = useState('');
  const [loadError, setLoadError] = useState('');
  const [serverWriteAvailable, setServerWriteAvailable] = useState(false);

  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState('');
  const [actionSuccess, setActionSuccess] = useState('');
  const [pendingDocPreview, setPendingDocPreview] = useState(null);
  const [busyUid, setBusyUid] = useState('');
  const [copiedJson, setCopiedJson] = useState(false);

  const loadAdmins = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await adminsService.listAdmins();
      if (!res.ok) {
        setAdmins([]);
        setLoadError(res.message || 'دریافت فهرست مدیران ناموفق بود.');
        return;
      }
      setAdmins(Array.isArray(res.admins) ? res.admins : []);
      setActiveCount(Number(res.activeCount || 0));
      setCallerUid(String(res.callerUid || ''));
      setServerWriteAvailable(Boolean(res.serverWriteCapability?.available));
    } catch (err) {
      setAdmins([]);
      setLoadError(err?.message || 'خطا در برقراری ارتباط با سرور برای دریافت فهرست مدیران.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdmins();
  }, [loadAdmins]);

  const handleAddSubmit = async (e) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (submitting || !cleanEmail) return;

    setSubmitting(true);
    setActionError('');
    setActionSuccess('');
    setPendingDocPreview(null);
    try {
      const res = await adminsService.addAdminByEmail(cleanEmail);
      if (res.ok) {
        setActionSuccess(res.message || 'مدیر جدید با موفقیت اضافه شد.');
        setEmail('');
        await loadAdmins();
        return;
      }
      setActionError(res.message || 'ثبت مدیر جدید انجام نشد.');
      if (res.consoleGuide?.documentPreview) {
        setPendingDocPreview(res.consoleGuide.documentPreview);
      }
    } catch (err) {
      setActionError(err?.message || 'خطا در ارسال درخواست افزودن مدیر.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (entry, nextActive) => {
    if (busyUid) return;
    setBusyUid(entry.uid);
    setActionError('');
    setActionSuccess('');
    try {
      const res = await adminsService.setAdminActiveStatus(entry.uid, nextActive);
      if (res.ok) {
        setActionSuccess(res.message || 'وضعیت مدیر به‌روزرسانی شد.');
        await loadAdmins();
        return;
      }
      setActionError(res.message || 'تغییر وضعیت مدیر انجام نشد.');
    } catch (err) {
      setActionError(err?.message || 'خطا در ارسال درخواست تغییر وضعیت.');
    } finally {
      setBusyUid('');
    }
  };

  const previewJson = JSON.stringify(
    pendingDocPreview || {
      active: true,
      role: 'admin',
      ...(email.trim() ? { email: email.trim().toLowerCase() } : {}),
    },
    null,
    2
  );

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(previewJson);
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="space-y-6" dir="rtl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border border-border bg-card/50 p-4 sm:p-5">
        <div className="space-y-1">
          <h2 className="font-fa-display text-lg sm:text-xl text-ghost flex items-center gap-2">
            <Users size={20} className="text-nova" />
            مدیریت مدیران پنل
          </h2>
          <p className="text-xs text-muted-foreground">
            فهرست مدیران مجاز در کالکشن <span className="font-mono-tech text-nova" dir="ltr">admins</span> — تعداد مدیران فعال: <strong className="text-ghost">{activeCount}</strong>
          </p>
        </div>
        <button
          type="button"
          onClick={loadAdmins}
          disabled={loading}
          className="h-9 px-3.5 border border-border text-xs font-bold text-ghost hover:border-nova hover:text-nova transition-colors inline-flex items-center gap-1.5 disabled:opacity-50"
        >
          {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          تازه‌سازی
        </button>
      </div>

      {/* Honest Starter Tier Notice */}
      {!serverWriteAvailable && (
        <div className="border border-amber-500/40 bg-amber-500/5 p-4 space-y-3 text-xs leading-relaxed">
          <div className="flex items-start gap-2 text-amber-300 font-bold">
            <AlertTriangle size={16} className="shrink-0 mt-0.5" />
            <span>محدودیت پلن Starter Tier در افزودن/حذف خودکار سمت سرور</span>
          </div>
          <p className="text-muted-foreground">
            این پروژه روی <strong className="text-ghost">Google AI Studio Starter Tier</strong> قرار دارد و سرور اجازه اجرای Firebase Admin SDK برای پیدا کردن خودکار UID از روی ایمیل (<span className="font-mono-tech" dir="ltr">getUserByEmail</span>) یا نوشتن مستقیم در سند قفل‌شده <span className="font-mono-tech text-nova" dir="ltr">admins/{'{uid}'}</span> را ندارد. برای حفظ امنیت و عدم تضعیف قوانین Firestore، هیچ عملیات جعلی یا کلاینت‌محور روی <span className="font-mono-tech" dir="ltr">admins</span> انجام نمی‌شود.
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <a
              href={FIREBASE_AUTH_USERS_URL}
              target="_blank"
              rel="noreferrer"
              className="h-8 px-3 border border-amber-400/50 text-amber-200 hover:bg-amber-500/15 inline-flex items-center gap-1.5 text-[11px] font-bold"
            >
              کاربران Firebase Auth <ExternalLink size={12} />
            </a>
            <a
              href={FIREBASE_ADMINS_COL_URL}
              target="_blank"
              rel="noreferrer"
              className="h-8 px-3 border border-nova/50 text-nova hover:bg-nova/10 inline-flex items-center gap-1.5 text-[11px] font-bold"
            >
              کالکشن admins در Firestore <ExternalLink size={12} />
            </a>
          </div>
          <p className="text-[11px] text-muted-foreground">
            برای فعال‌شدن مدیریت کاملاً خودکار از سمت سرور، می‌توانید پروژه را به Google Cloud استاندارد (با IAM و Billing) ارتقا دهید:{' '}
            <a
              href="https://docs.cloud.google.com/docs/starter-tier"
              target="_blank"
              rel="noreferrer"
              className="text-nova hover:underline"
            >
              مستندات Starter Tier
            </a>
            {' · '}
            <a
              href="https://console.cloud.google.com/welcome"
              target="_blank"
              rel="noreferrer"
              className="text-nova hover:underline"
            >
              کنسول ارتقای پروژه
            </a>
          </p>
        </div>
      )}

      {/* Add Admin by Email Form */}
      <form onSubmit={handleAddSubmit} className="border border-border bg-card/50 p-4 sm:p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-ghost">
          <UserPlus size={16} className="text-nova" />
          افزودن مدیر با ایمیل حساب Firebase Auth
        </div>
        <div className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="email"
            dir="ltr"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (actionError) setActionError('');
            }}
            placeholder="example@gmail.com"
            disabled={submitting}
            className="flex-1 h-11 bg-background border border-border px-3.5 text-sm text-ghost text-left focus:border-nova focus:outline-none disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={submitting || !email.trim()}
            className="h-11 px-5 bg-nova text-white text-xs font-bold clip-speed hover:bg-nova/90 transition-colors inline-flex items-center justify-center gap-2 disabled:opacity-40"
          >
            {submitting ? <Loader2 size={15} className="animate-spin" /> : <UserPlus size={15} />}
            بررسی و افزودن مدیر
          </button>
        </div>

        {actionSuccess && (
          <div className="border border-green-500/40 bg-green-500/10 px-3.5 py-2.5 text-xs text-green-300 leading-relaxed">
            {actionSuccess}
          </div>
        )}

        {actionError && (
          <div className="border border-sport/50 bg-sport/10 px-3.5 py-3 text-xs text-sport leading-relaxed space-y-2">
            <p>{actionError}</p>
            {pendingDocPreview && (
              <div className="border border-border bg-background/80 p-3 text-ghost space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-bold text-nova">فیلدهای آماده برای ثبت در admins/{'{UID}'}</span>
                  <button
                    type="button"
                    onClick={handleCopyJson}
                    className="inline-flex items-center gap-1 px-2 py-0.5 border border-border hover:border-nova text-[10px]"
                  >
                    {copiedJson ? <Check size={11} className="text-green-400" /> : <Copy size={11} />}
                    {copiedJson ? 'کپی شد' : 'کپی'}
                  </button>
                </div>
                <pre className="font-mono-tech text-[11px] text-left text-muted-foreground overflow-x-auto" dir="ltr">
                  {previewJson}
                </pre>
              </div>
            )}
          </div>
        )}

        {/* Short Manual Steps for Starter Tier */}
        <div className="border-t border-border pt-3 space-y-1.5 text-[11px] text-muted-foreground leading-relaxed">
          <p className="font-bold text-ghost">مراحل ساده افزودن مدیر جدید در Firebase Console:</p>
          <ol className="list-decimal list-inside space-y-1">
            <li>در بخش Authentication ← Users، مطمئن شوید حساب ایمیل موردنظر وجود دارد (در صورت نبود، با Add user بسازید) و مقدار <span className="font-mono-tech text-nova" dir="ltr">User UID</span> آن را کپی کنید.</li>
            <li>در Firestore دیتابیس <span className="font-mono-tech text-nova" dir="ltr">{FIRESTORE_DB_ID}</span> وارد کالکشن <span className="font-mono-tech text-nova" dir="ltr">admins</span> شوید و با Document ID برابر همان UID یک سند جدید بسازید.</li>
            <li>فیلدهای <span className="font-mono-tech text-nova" dir="ltr">active: true</span> (boolean) و <span className="font-mono-tech text-nova" dir="ltr">role: "admin"</span> (string) را ثبت کنید. پس از ذخیره، دکمه «تازه‌سازی» را بزنید.</li>
          </ol>
        </div>
      </form>

      {/* Current Admins List */}
      <div className="border border-border bg-card/50 overflow-hidden">
        <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-ghost">مدیران ثبت‌شده</span>
          <span className="text-[11px] font-mono-tech text-muted-foreground">{admins.length} سند</span>
        </div>

        {loading ? (
          <div className="p-6 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
            <Loader2 size={16} className="animate-spin text-nova" />
            در حال دریافت فهرست مدیران…
          </div>
        ) : loadError ? (
          <div className="p-4 text-xs text-sport text-center">{loadError}</div>
        ) : admins.length === 0 ? (
          <div className="p-6 text-xs text-muted-foreground text-center">سندی در کالکشن admins یافت نشد.</div>
        ) : (
          <div className="divide-y divide-border">
            {admins.map((a) => {
              const isSelf = a.uid === callerUid;
              const isLastActive = a.active && activeCount <= 1;
              const cannotDeactivate = isSelf || isLastActive;
              const deactivateTitle = isSelf
                ? 'نمی‌توانید دسترسی خودتان را غیرفعال کنید.'
                : isLastActive
                  ? 'امکان غیرفعال‌کردن آخرین مدیر فعال وجود ندارد.'
                  : 'غیرفعال‌کردن دسترسی این مدیر';

              return (
                <div
                  key={a.uid}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 border text-[10px] font-bold border-nova/40 text-nova bg-nova/10">
                        <ShieldCheck size={11} />
                        {a.role === 'owner' ? 'مالک (owner)' : 'مدیر (admin)'}
                      </span>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 border text-[10px] font-bold ${
                          a.active
                            ? 'border-green-500/40 text-green-400 bg-green-500/10'
                            : 'border-border text-muted-foreground bg-background'
                        }`}
                      >
                        {a.active ? 'فعال' : 'غیرفعال'}
                      </span>
                      {isSelf && (
                        <span className="inline-flex items-center px-2 py-0.5 border border-amber-400/40 text-amber-300 bg-amber-500/10 text-[10px] font-bold">
                          شما
                        </span>
                      )}
                    </div>
                    {a.email && (
                      <p className="text-xs text-ghost font-medium truncate" dir="ltr">
                        {a.email}
                      </p>
                    )}
                    <p className="text-[11px] font-mono-tech text-muted-foreground truncate select-all" dir="ltr">
                      UID: {a.uid}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {a.active ? (
                      <button
                        type="button"
                        disabled={cannotDeactivate || busyUid === a.uid}
                        title={deactivateTitle}
                        onClick={() => handleToggleActive(a, false)}
                        className="h-9 px-3 border border-sport/50 text-sport hover:bg-sport/10 text-[11px] font-bold inline-flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {busyUid === a.uid ? <Loader2 size={13} className="animate-spin" /> : <ShieldOff size={13} />}
                        غیرفعال‌کردن
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyUid === a.uid}
                        onClick={() => handleToggleActive(a, true)}
                        className="h-9 px-3 border border-green-500/50 text-green-400 hover:bg-green-500/10 text-[11px] font-bold inline-flex items-center gap-1.5 disabled:opacity-40"
                      >
                        {busyUid === a.uid ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={13} />}
                        فعال‌سازی
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
