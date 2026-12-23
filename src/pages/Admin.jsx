import { useEffect, useState, useCallback, useRef } from 'react';
import {
  Image as ImageIcon,
  Trash2,
  Pencil,
  Plus,
  X,
  Package,
  ClipboardList,
  Send,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Tag,
  BarChart3,
  FolderTree,
  Settings,
  Save,
  LogOut,
  Star,
  Upload,
  RefreshCw,
  RotateCcw,
  Clock,
  CreditCard,
  Ban,
  History,
  ShieldCheck,
  Receipt,
  Truck,
  Activity,
  Link2,
  ExternalLink,
  MoreVertical,
  FileDown,
  Users,
  Check,
  FolderPlus,
  Copy,
  ShoppingBag,
} from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  STATUS_LABELS,
  STATUS_COLORS,
  PAYMENT_LABELS,
  PAYMENT_COLORS,
  SHIPPING_LABELS,
  formatPrice,
  getCarrierTrackingUrl,
  normalizeOrderStatus,
} from '@/lib/brand';
import {
  buildVariantMatrix,
  generateVariantSku,
  totalStock,
  hasValidSizeChart,
} from '@/lib/sizeEngine';
import {
  parseTomanInput,
  isSuspiciousLegacyPrice,
} from '@/lib/currency';
import { useAuth } from '@/lib/AuthContext';
import { productsService } from '@/services/products';
import {
  categoriesService,
  findCategoryForProduct,
  matchProductCategory,
  mergeWithDefaultCategories,
  slugifyCategory,
} from '@/services/categories';
import { storageService } from '@/services/storage';
import { ordersService } from '@/services/orders';
import { runAdminE2EVerification } from '@/services/e2eTest';
import { telegramService } from '@/services/telegram';
import SmartImage from '@/components/ui/image';
import SizeChartEditor from '@/components/SizeChartEditor';
import DiscountsManager from '@/components/admin/DiscountsManager';
import StatsPanel from '@/components/admin/StatsPanel';
import CategoriesManager from '@/components/admin/CategoriesManager';
import StoreSettingsManager from '@/components/admin/StoreSettingsManager';
import PaymentsManager from '@/components/admin/PaymentsManager';
import AdminsManager from '@/components/admin/AdminsManager';
import ApproveDiagnosticPanel from '@/components/admin/ApproveDiagnosticPanel';
import TomanInput from '@/components/ui/TomanInput';
import { useSeo } from '@/lib/useSeo';
import { useStoreSettings } from '@/lib/useStoreSettings';
import { downloadOrderInvoicePdf } from '@/lib/invoicePdf';
import { DEFAULT_CATEGORY_OPTIONS, OTHER_CATEGORY_OPTION } from '@/lib/defaultCategoryAssets';
import CategoryVisual from '@/components/CategoryVisual';

function friendlyError(err) {
  const raw = String(err?.message || err || '').trim();
  // Parse structured JSON thrown by handleFirestoreError(error, operationType, path)
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.path || parsed.operationType)) {
        const op = String(parsed.operationType || 'unknown').toUpperCase();
        const path = String(parsed.path || 'unknown');
        const inner = String(parsed.error || '');
        const isDenied =
          inner.includes('permission-denied') ||
          inner.includes('Missing or insufficient permissions') ||
          String(err?.code || '').toLowerCase() === 'permission-denied';
        if (isDenied) {
          return `خطای دسترسی Firestore (403 PERMISSION_DENIED) — عملیات: ${op} | مسیر: ${path}`;
        }
        return `خطای Firestore — عملیات: ${op} | مسیر: ${path}${inner ? ` (${inner})` : ''}`;
      }
    } catch {
      // fall through to standard formatting
    }
  }

  const directOp = String(err?.firestoreOp || '').trim().toUpperCase();
  const directPath = String(err?.firestorePath || '').trim();
  const failingWriteName = String(err?.failingWriteName || '').trim();
  const failingCondition = String(err?.failingCondition || '').trim();
  const steps = Array.isArray(err?.firestoreSteps) ? err.firestoreSteps : [];
  if (failingWriteName && !raw.includes(failingWriteName)) {
    const condSuffix = failingCondition ? ` (شرط: ${failingCondition})` : '';
    const writeSteps = steps
      .filter((s) => s?.op === 'UPDATE' || s?.op === 'CREATE' || s?.op === 'DELETE')
      .map((s) => `${s.op} ${s.path}`);
    const txSuffix = writeSteps.length > 0 ? ` | عملیات‌های تراکنش: ${writeSteps.join(' , ')}` : '';
    if (
      raw.includes('permission-denied') ||
      raw.includes('Missing or insufficient permissions') ||
      String(err?.code || '').toLowerCase() === 'permission-denied'
    ) {
      return `خطای دسترسی Firestore (403 PERMISSION_DENIED) — نوشتن ردشده: ${failingWriteName}${condSuffix}${txSuffix}`;
    }
    return `${raw} — نوشتن ردشده: ${failingWriteName}${condSuffix}${txSuffix}`;
  }
  if (directOp && directPath && !raw.includes(directPath)) {
    const writeSteps = steps
      .filter((s) => s?.op === 'UPDATE' || s?.op === 'CREATE' || s?.op === 'DELETE')
      .map((s) => `${s.op} ${s.path}`);
    const txSuffix = writeSteps.length > 0 ? ` | عملیات‌های تراکنش: ${writeSteps.join(' , ')}` : '';
    if (
      raw.includes('permission-denied') ||
      raw.includes('Missing or insufficient permissions') ||
      String(err?.code || '').toLowerCase() === 'permission-denied'
    ) {
      return `خطای دسترسی Firestore (403 PERMISSION_DENIED) — عملیات: ${directOp} | مسیر: ${directPath}${txSuffix}`;
    }
    return `${raw} — عملیات: ${directOp} | مسیر: ${directPath}${txSuffix}`;
  }

  return raw || 'خطای غیرمنتظره رخ داد.';
}

function parseListInput(str, sepRegex) {
  return [...new Set(String(str || '').split(sepRegex).map((s) => s.trim()).filter(Boolean))];
}

const FIRESTORE_STATUS_TEXT = {
  requires_client_auth:
    'برای اجرای عملیات مدیریتی Firestore، باید با ایمیل و رمز عبور حساب Firebase Auth مدیر وارد شوید.',
  unauthenticated:
    'نشست فعال Firebase Auth یافت نشد. لطفاً دوباره با ایمیل و رمز مدیر وارد شوید.',
  unsupported_provider:
    'ورود مدیر فقط با حساب ایمیل و رمز عبور Firebase Auth (provider=password) مجاز است.',
  project_mismatch:
    'عدم تطابق شناسه پروژه Firebase با vibrant-abbey-41w5c.',
  database_mismatch:
    'عدم تطابق شناسه دیتابیس Firestore با دیتابیس اختصاصی NOVA SPORT.',
  not_in_admins_collection:
    'کاربر با موفقیت وارد Firebase Auth شد، اما سند آن در کالکشن admins با active: true و نقش owner یا admin ثبت نشده است.',
  error:
    'خطای موقت در ارتباط با Firebase Authentication یا Firestore رخ داد. چند ثانیه دیگر دکمه بررسی مجدد را بزنید.',
};

export default function Admin() {
  useSeo({ title: 'پنل مدیریت', noindex: true });
  const {
    actorLabel,
    firestoreAuthReady,
    firestoreAuthStatus,
    firebaseErrorCode,
    adminDocStatus,
    pendingFirebaseUid,
    logout,
    refreshSession,
  } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState('products');
  const [products, setProducts] = useState([]);
  const [orders, setOrders] = useState([]);
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [productsError, setProductsError] = useState('');
  const [ordersError, setOrdersError] = useState('');
  const [editing, setEditing] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [recheckingFs, setRecheckingFs] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagResult, setDiagResult] = useState(null);
  const [writeTestBusy, setWriteTestBusy] = useState(false);
  const [writeTestResult, setWriteTestResult] = useState(null);
  const [tgAction, setTgAction] = useState(null);
  const [tgActionBusy, setTgActionBusy] = useState(false);
  const [tgActionError, setTgActionError] = useState('');
  const [tgActionDone, setTgActionDone] = useState('');
  const [tgPayRef, setTgPayRef] = useState('');
  const [tgPayMethod, setTgPayMethod] = useState('manual_bank_account_check');
  const [tgBankVerified, setTgBankVerified] = useState(false);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!firestoreAuthReady) {
      setProducts([]);
      setOrders([]);
      setCategories([]);
      setProductsError('');
      setOrdersError('');
      setLoading(false);
      return;
    }

    if (!silent) setLoading(true);
    setProductsError('');
    setOrdersError('');

    const [pRes, cRes, oRes] = await Promise.allSettled([
      productsService.getAllProductsAdmin({ includeDeleted: true }),
      categoriesService.getAllCategoriesAdmin({ includeDeleted: false }),
      ordersService.getAllOrdersAdmin(),
    ]);

    if (pRes.status === 'fulfilled') {
      setProducts(pRes.value || []);
    } else if (!silent) {
      setProducts([]);
      setProductsError(friendlyError(pRes.reason));
    }

    if (cRes.status === 'fulfilled') {
      setCategories(cRes.value || []);
    }

    if (oRes.status === 'fulfilled') {
      setOrders(oRes.value || []);
    } else if (!silent) {
      setOrders([]);
      setOrdersError(friendlyError(oRes.reason));
    }

    setLoading(false);
  }, [firestoreAuthReady]);

  useEffect(() => {
    load();
  }, [load]);

  const rawTabParam = searchParams.get('tab') || '';
  const rawActionToken = searchParams.get('actionToken') || '';

  useEffect(() => {
    const validTabs = new Set(['stats', 'products', 'orders', 'payments', 'categories', 'discounts', 'settings', 'telegram']);
    if (rawTabParam && validTabs.has(rawTabParam)) {
      setTab(rawTabParam);
    }
  }, [rawTabParam]);

  useEffect(() => {
    if (!rawActionToken) return;
    let active = true;
    setTgActionError('');
    setTgActionDone('');
    telegramService.inspectTelegramAction(rawActionToken).then((res) => {
      if (!active) return;
      if (!res?.ok) {
        setTgAction(null);
        setTgActionError(res?.message || 'لینک امن تلگرام نامعتبر یا منقضی شده است.');
        return;
      }
      setTgAction({
        token: rawActionToken,
        orderId: res.orderId,
        action: res.action,
        expiresAt: res.expiresAt,
      });
      setTab(res.action === 'approve_payment' || res.action === 'reject_payment' ? 'payments' : 'orders');
    }).catch(() => {
      if (active) setTgActionError('خطا در بررسی لینک امن تلگرام.');
    });
    return () => { active = false; };
  }, [rawActionToken]);

  const clearTgActionParam = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('actionToken');
    setSearchParams(next, { replace: true });
    setTgAction(null);
    setTgPayRef('');
    setTgPayMethod('manual_bank_account_check');
    setTgBankVerified(false);
  };

  const handleConfirmTgAction = async () => {
    if (!tgAction || tgActionBusy) return;
    setTgActionBusy(true);
    setTgActionError('');
    try {
      const { token, orderId, action } = tgAction;
      if (action === 'approve_order') {
        await ordersService.approveOrderRequest(orderId, { actorLabel: actorLabel || 'مدیر فروشگاه (لینک امن تلگرام)' });
      } else if (action === 'reject_order') {
        await ordersService.rejectOrderRequest(orderId, {
          reason: 'عدم موجودی سایز درخواستی با بررسی مدیر',
          actorLabel: actorLabel || 'مدیر فروشگاه (لینک امن تلگرام)',
        });
      } else if (action === 'approve_payment') {
        const cleanRef = tgPayRef.trim();
        if (!tgBankVerified) {
          throw new Error('ابتدا باید تیک تأیید مشاهده واقعی واریز در حساب بانکی فروشگاه را بزنید.');
        }
        if (cleanRef.replace(/[^a-zA-Z0-9]/g, '').length < 4) {
          throw new Error('وارد کردن شماره پیگیری/ارجاع بانکی معتبر (حداقل ۴ کاراکتر) الزامی است.');
        }
        await ordersService.confirmOrderPayment(orderId, {
          paymentRef: cleanRef,
          verificationMethod: tgPayMethod,
          bankCreditVerified: true,
          actorLabel: actorLabel || 'مدیر فروشگاه (لینک امن تلگرام)',
        });
      } else if (action === 'reject_payment') {
        await ordersService.rejectPaymentRequest(orderId, {
          reason: 'تصویر رسید نامعتبر، ناخوانا یا با مبلغ سفارش مطابقت ندارد',
          actorLabel: actorLabel || 'مدیر فروشگاه (لینک امن تلگرام)',
        });
      } else {
        throw new Error('عملیات لینک امن پشتیبانی نمی‌شود.');
      }
      await telegramService.consumeTelegramAction(token).catch(() => {});
      clearTgActionParam();
      setTgActionDone(`عملیات روی سفارش ${orderId} با موفقیت ثبت شد.`);
      await load({ silent: true });
    } catch (err) {
      setTgActionError(friendlyError(err));
    } finally {
      setTgActionBusy(false);
    }
  };

  const handleRecheckFirestore = async () => {
    if (recheckingFs) return;
    setRecheckingFs(true);
    try {
      await refreshSession();
    } finally {
      setRecheckingFs(false);
    }
  };

  const handleRunFirestoreDiagnostic = async () => {
    if (diagBusy) return;
    setDiagOpen(true);
    setDiagBusy(true);
    setDiagResult(null);
    try {
      const res = await telegramService.runFirestoreDiagnostic();
      setDiagResult(res);
    } catch (err) {
      setDiagResult({ ok: false, error: err?.message || String(err) });
    } finally {
      setDiagBusy(false);
    }
  };

  const handleRunWriteTest = async () => {
    if (writeTestBusy) return;
    setWriteTestBusy(true);
    setWriteTestResult(null);
    try {
      const res = await telegramService.runFirestoreWriteTest();
      setWriteTestResult(res);
    } catch (err) {
      setWriteTestResult({ ok: false, error: err?.message || String(err) });
    } finally {
      setWriteTestBusy(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    await logout();
    navigate('/login', { replace: true });
  };

  const activeProductsCount = products.filter((p) => !p.deleted).length;
  const pendingApprovalCount = orders.filter(
    (o) => normalizeOrderStatus(o.status) === 'awaiting_admin_confirmation'
  ).length;
  const pendingReceiptsCount = orders.filter(
    (o) =>
      (o.paymentStatus === 'pending_verification' ||
        o.paymentStatus === 'receipt_received' ||
        o.paymentStatus === 'under_review') &&
      !['rejected', 'cancelled', 'expired'].includes(normalizeOrderStatus(o.status))
  ).length;

  return (
    <div className="pt-20 min-h-screen">
      <div className="max-w-[1400px] mx-auto px-5 sm:px-6 py-8">
        <div className="font-fa-display text-xs text-nova tracking-wide mb-2">پنل مدیریت فروشگاه</div>
        <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="font-display text-4xl sm:text-5xl">
              <span className="text-nova">NOVA</span>
              <span className="text-sport">SPORT</span> <span className="text-ghost">MANAGE</span>
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 border border-nova/50 text-nova bg-nova/10 text-[11px] font-bold">
                <ShieldCheck size={12} />
                {actorLabel || 'مدیر فروشگاه'}
              </span>
              <span className={`inline-flex items-center gap-1 px-2 py-0.5 border text-[10px] font-mono-tech ${
                firestoreAuthReady
                  ? 'border-green-500/40 text-green-400 bg-green-500/5'
                  : 'border-amber-500/40 text-amber-300 bg-amber-500/5'
              }`}>
                {firestoreAuthReady ? 'Firestore Admin: متصل (Firebase Auth)' : 'Firestore Admin: نیازمند ورود Firebase Auth'}
              </span>
              <button
                type="button"
                onClick={handleRunFirestoreDiagnostic}
                disabled={diagBusy}
                className="inline-flex items-center gap-1 px-2 py-0.5 border border-border text-[10px] font-mono-tech text-ghost hover:border-nova hover:text-nova transition-colors disabled:opacity-50"
              >
                {diagBusy ? <Loader2 size={11} className="animate-spin" /> : <Activity size={11} />}
                تست زنده دسترسی Firestore
              </button>
            </div>
          </div>
          <button
            type="button"
            disabled={loggingOut}
            onClick={handleLogout}
            className="h-11 px-4 border border-border text-xs font-bold text-muted-foreground hover:border-sport hover:text-sport flex items-center gap-2 disabled:opacity-50 transition-colors"
          >
            {loggingOut ? <Loader2 size={15} className="animate-spin" /> : <LogOut size={15} />}
            خروج از پنل مدیریت
          </button>
        </div>

        {diagOpen && (
          <div className="mb-6 border border-nova/40 bg-card/40 p-4 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
              <span className="font-bold text-nova flex items-center gap-1.5">
                <Activity size={14} /> گزارش زنده عیب‌یابی دسترسی مدیریت Firestore
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={writeTestBusy}
                  onClick={handleRunWriteTest}
                  className="h-8 px-3 border border-green-500/50 text-green-400 text-[11px] font-bold inline-flex items-center gap-1.5 hover:bg-green-500/10 disabled:opacity-50"
                >
                  {writeTestBusy ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />}
                  تست واقعی Write/Read/Delete
                </button>
                <button
                  type="button"
                  onClick={() => setDiagOpen(false)}
                  className="h-8 w-8 grid place-items-center border border-border text-muted-foreground hover:text-ghost"
                  aria-label="بستن"
                >
                  <X size={14} />
                </button>
              </div>
            </div>

            {diagBusy ? (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Loader2 size={14} className="animate-spin text-nova" /> در حال بررسی احراز هویت داخلی و خواندن کالکشن‌های Firestore...
              </div>
            ) : diagResult ? (
              <div className="space-y-2">
                <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2 font-mono-tech text-[11px]">
                  <div className="border border-border px-2.5 py-1.5">
                    Auth Status: <span className={diagResult.firestoreAuthReady ? 'text-green-400' : 'text-sport'}>{diagResult.firestoreAuthStatus || '—'}</span>
                  </div>
                  <div className="border border-border px-2.5 py-1.5">
                    Admin Doc: <span className="text-ghost">{diagResult.adminDocStatus || '—'}</span>
                  </div>
                  <div className="border border-border px-2.5 py-1.5" dir="ltr">
                    UID: <span className="text-nova">{diagResult.uid || 'none'}</span>
                  </div>
                  <div className="border border-border px-2.5 py-1.5">
                    Session: <span className="text-ghost">{diagResult.sessionTransport || '—'}</span>
                  </div>
                </div>
                {diagResult.firebaseErrorCode && (
                  <div className="text-sport font-mono-tech text-[11px]" dir="ltr">
                    Firebase Error Code: {diagResult.firebaseErrorCode}
                  </div>
                )}
                {diagResult.collections && (
                  <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2 font-mono-tech text-[11px]">
                    {Object.entries(diagResult.collections).map(([col, st]) => (
                      <div
                        key={col}
                        className={`border px-2.5 py-1.5 ${
                          st.ok ? 'border-green-500/40 text-green-400 bg-green-500/5' : 'border-sport/40 text-sport bg-sport/5'
                        }`}
                        dir="ltr"
                      >
                        {col}: {st.ok ? `OK (${st.status})` : `FAIL (${st.status || st.error})`}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            {writeTestResult && (
              <div
                className={`border p-2.5 font-mono-tech text-[11px] space-y-1 ${
                  writeTestResult.ok
                    ? 'border-green-500/40 text-green-400 bg-green-500/5'
                    : 'border-sport/40 text-sport bg-sport/5'
                }`}
              >
                <div>
                  {writeTestResult.ok
                    ? 'تست ایزوله نوشتن/خواندن/حذف با موفقیت کامل انجام شد و سند آزمایشی پاک‌سازی گردید.'
                    : `تست نوشتن ناموفق بود: ${writeTestResult.message || writeTestResult.error || 'unknown_error'}`}
                </div>
                {(writeTestResult.create || writeTestResult.read || writeTestResult.delete) && (
                  <div dir="ltr" className="text-[10px] opacity-90">
                    create: {writeTestResult.create?.ok ? `OK (${writeTestResult.create.status})` : `FAIL (${writeTestResult.create?.status ?? '—'})`}
                    {' · '}read: {writeTestResult.read?.ok ? `OK (${writeTestResult.read.status})` : `FAIL (${writeTestResult.read?.status ?? '—'})`}
                    {' · '}delete: {writeTestResult.delete?.ok ? `OK (${writeTestResult.delete.status})` : `FAIL (${writeTestResult.delete?.status ?? '—'})`}
                    {writeTestResult.docPath ? ` · path: ${writeTestResult.docPath}` : ''}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {!firestoreAuthReady && (
          <div className="mb-6 border border-amber-500/40 bg-amber-500/5 p-4 space-y-3 text-xs leading-relaxed">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-amber-300 font-bold">
                <AlertTriangle size={16} className="shrink-0" />
                <span>اتصال امن Firestore برای نوشتن/مدیریت داده‌ها هنوز فعال نشده است</span>
              </div>
              <button
                type="button"
                disabled={recheckingFs}
                onClick={handleRecheckFirestore}
                className="h-9 px-3 border border-amber-400/60 text-amber-200 hover:bg-amber-500/15 text-[11px] font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {recheckingFs ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                بررسی مجدد اتصال Firestore
              </button>
            </div>
            {(firestoreAuthStatus || firebaseErrorCode || adminDocStatus) && (
              <div className="border border-amber-500/30 bg-background/60 px-3 py-2 text-ghost font-medium space-y-1">
                {firestoreAuthStatus && FIRESTORE_STATUS_TEXT[firestoreAuthStatus] && (
                  <div>{FIRESTORE_STATUS_TEXT[firestoreAuthStatus]}</div>
                )}
                <div className="font-mono-tech text-[11px] text-amber-200/90 flex flex-wrap gap-x-4 gap-y-0.5" dir="ltr">
                  {firestoreAuthStatus && <span>status={firestoreAuthStatus}</span>}
                  {adminDocStatus && <span>adminDoc={adminDocStatus}</span>}
                  {firebaseErrorCode && <span>firebaseError={firebaseErrorCode}</span>}
                </div>
                {pendingFirebaseUid && (
                  <div className="mt-1 font-mono-tech text-[11px] text-nova select-all" dir="ltr">
                    admins/{pendingFirebaseUid} → {'{ active: true, role: "owner" }'}
                  </div>
                )}
              </div>
            )}
            <p className="text-muted-foreground">
              تمام عملیات مدیریتی سفارش‌ها، پرداخت‌ها و موجودی مستقیماً با نشست معتبر Firebase Client Auth مدیر اجرا می‌شوند. برای فعال‌سازی دسترسی، موارد زیر را بررسی کنید:
            </p>
            <ol className="list-decimal list-inside space-y-1 text-muted-foreground">
              <li>
                از پنل خارج شوید و با <strong className="text-ghost">ایمیل و رمز عبور حساب Firebase Auth مدیر</strong> وارد شوید.
              </li>
              <li>
                مطمئن شوید گزینه <strong className="text-ghost">Email/Password</strong> در Firebase Console ← Authentication ← Sign-in method فعال است.
              </li>
              <li>
                سند <span className="font-mono-tech text-nova">admins/{pendingFirebaseUid || '{UID}'}</span> باید با <span className="font-mono-tech text-nova">active: true</span> و <span className="font-mono-tech text-nova">role: &quot;admin&quot;</span> یا <span className="font-mono-tech text-nova">&quot;owner&quot;</span> در همین دیتابیس ثبت شده باشد.
              </li>
            </ol>
          </div>
        )}

        {(tgAction || tgActionError || tgActionDone) && (
          <div className={`mb-5 p-4 border text-xs space-y-3 ${
            tgActionError
              ? 'border-sport/50 bg-sport/10 text-sport'
              : tgActionDone
                ? 'border-green-500/50 bg-green-500/10 text-green-400'
                : 'border-nova/50 bg-nova/10 text-ghost'
          }`}>
            {tgAction ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <p className="font-bold text-sm flex items-center gap-2 text-nova">
                      <ShieldCheck size={16} />
                      درخواست امن از تلگرام آماده اجرا است
                    </p>
                    <p className="text-ghost/90">
                      سفارش: <span className="font-mono-tech text-nova" dir="ltr">{tgAction.orderId}</span>
                      {' — '}
                      عملیات:{' '}
                      <strong>
                        {tgAction.action === 'approve_order'
                          ? 'تأیید موجودی و صدور مهلت پرداخت'
                          : tgAction.action === 'reject_order'
                            ? 'رد درخواست سفارش'
                            : tgAction.action === 'approve_payment'
                              ? 'تأیید رسید و پرداخت (نیازمند بررسی بانکی)'
                              : 'رد رسید پرداخت'}
                      </strong>
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={tgActionBusy}
                      onClick={clearTgActionParam}
                      className="h-9 px-3 border border-border text-muted-foreground hover:text-ghost"
                    >
                      انصراف
                    </button>
                    <button
                      type="button"
                      disabled={
                        tgActionBusy ||
                        !firestoreAuthReady ||
                        (tgAction.action === 'approve_payment' && (!tgBankVerified || tgPayRef.trim().length < 4))
                      }
                      onClick={handleConfirmTgAction}
                      className="h-9 px-4 bg-nova text-black font-bold inline-flex items-center gap-1.5 disabled:opacity-40"
                    >
                      {tgActionBusy ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                      اجرای قطعی عملیات
                    </button>
                  </div>
                </div>
                {tgAction.action === 'approve_payment' && (
                  <div className="border-t border-nova/30 pt-2.5 space-y-2">
                    <div className="grid sm:grid-cols-2 gap-2">
                      <input
                        value={tgPayRef}
                        onChange={(e) => setTgPayRef(e.target.value)}
                        placeholder="شماره پیگیری/ارجاع بانکی (الزامی، حداقل ۴ کاراکتر)"
                        className="h-9 bg-background border border-border px-2.5 text-xs focus:border-nova outline-none"
                        dir="ltr"
                      />
                      <select
                        value={tgPayMethod}
                        onChange={(e) => setTgPayMethod(e.target.value)}
                        className="h-9 bg-background border border-border px-2 text-xs focus:border-nova outline-none"
                      >
                        <option value="manual_bank_account_check">بررسی دستی حساب بانکی</option>
                        <option value="bank_statement_reconciliation">تطبیق صورت‌حساب بانکی</option>
                      </select>
                    </div>
                    <label className="flex items-start gap-2 text-[11px] text-amber-200 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={tgBankVerified}
                        onChange={(e) => setTgBankVerified(e.target.checked)}
                        className="mt-0.5 accent-green-500"
                      />
                      <span>تأیید می‌کنم واریز واقعی را شخصاً در حساب بانکی فروشگاه مشاهده و با شماره پیگیری بالا تطبیق داده‌ام.</span>
                    </label>
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  {tgActionError ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
                  {tgActionError || tgActionDone}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setTgActionError('');
                    setTgActionDone('');
                    clearTgActionParam();
                  }}
                  className="text-muted-foreground hover:text-ghost"
                >
                  <X size={14} />
                </button>
              </div>
            )}
          </div>
        )}

        <div className="flex gap-2 mb-6 border-b border-border overflow-x-auto scrollbar-hide">
          <TabBtn active={tab === 'stats'} onClick={() => setTab('stats')} icon={<BarChart3 size={16} />}>
            آمار فروش
          </TabBtn>
          <TabBtn active={tab === 'products'} onClick={() => setTab('products')} icon={<Package size={16} />}>
            محصولات <span className="text-muted-foreground">({activeProductsCount})</span>
          </TabBtn>
          <TabBtn active={tab === 'orders'} onClick={() => setTab('orders')} icon={<ClipboardList size={16} />}>
            سفارش‌ها <span className="text-muted-foreground">({orders.length})</span>
            {pendingApprovalCount > 0 && (
              <span className="px-1.5 py-0.5 text-[10px] font-mono-tech bg-amber-500/20 border border-amber-400/60 text-amber-300">
                {pendingApprovalCount} جدید
              </span>
            )}
          </TabBtn>
          <TabBtn active={tab === 'payments'} onClick={() => setTab('payments')} icon={<Receipt size={16} />}>
            پرداخت‌ها و رسیدها
            {pendingReceiptsCount > 0 && (
              <span className="px-1.5 py-0.5 text-[10px] font-mono-tech bg-amber-500/20 border border-amber-400/50 text-amber-300">
                {pendingReceiptsCount}
              </span>
            )}
          </TabBtn>
          <TabBtn active={tab === 'categories'} onClick={() => setTab('categories')} icon={<FolderTree size={16} />}>
            دسته‌بندی‌ها <span className="text-muted-foreground">({categories.length})</span>
          </TabBtn>
          <TabBtn active={tab === 'discounts'} onClick={() => setTab('discounts')} icon={<Tag size={16} />}>
            تخفیف‌ها
          </TabBtn>
          <TabBtn active={tab === 'settings'} onClick={() => setTab('settings')} icon={<Settings size={16} />}>
            تنظیمات فروشگاه
          </TabBtn>
          <TabBtn active={tab === 'telegram'} onClick={() => setTab('telegram')} icon={<Send size={16} />}>
            تلگرام
          </TabBtn>
          <TabBtn active={tab === 'admins'} onClick={() => setTab('admins')} icon={<Users size={16} />}>
            مدیران
          </TabBtn>
        </div>

        {loading ? (
          <div className="space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-16 bg-card animate-pulse" />
            ))}
          </div>
        ) : tab === 'products' ? (
          <ProductsManager
            products={products}
            categories={categories}
            error={productsError}
            onEdit={(p) => {
              setEditing(p);
              setShowForm(true);
            }}
            onDuplicate={(p) => {
              const baseCode = String(p.code || 'SKU').replace(/-COPY(?:-\d+)?$/i, '');
              const dupCode = `${baseCode}-COPY`;
              const clonedAssets = Array.isArray(p.imageAssets) && p.imageAssets.length > 0
                ? p.imageAssets.map((a, idx) => ({
                    url: a.url,
                    publicId: '',
                    isPrimary: idx === 0,
                  }))
                : (Array.isArray(p.images) ? p.images : []).map((url, idx) => ({
                    url,
                    publicId: '',
                    isPrimary: idx === 0,
                  }));
              const clonedVariants = Array.isArray(p.variants)
                ? p.variants.map((v) => ({
                    size: v.size || '',
                    color: v.color || '',
                    stock: Number(v.stock || 0),
                    active: v.active !== false,
                    sku: generateVariantSku(dupCode, v.size || '', v.color || ''),
                  }))
                : [];
              setEditing({
                ...p,
                id: undefined,
                _isDuplicate: true,
                name: `${p.name || 'محصول'} (کپی)`,
                code: dupCode,
                active: false,
                deleted: false,
                imageAssets: clonedAssets,
                images: clonedAssets.map((a) => a.url),
                variants: clonedVariants,
              });
              setShowForm(true);
            }}
            onProductMutated={(productId, mode) => {
              setProducts((prev) =>
                mode === 'hard_deleted'
                  ? prev.filter((item) => item.id !== productId)
                  : prev.map((item) =>
                      item.id === productId ? { ...item, active: false, deleted: true } : item
                    )
              );
            }}
            onReload={() => load({ silent: true })}
          />
        ) : tab === 'orders' ? (
          <OrdersManager orders={orders} error={ordersError} onReload={load} />
        ) : tab === 'payments' ? (
          <PaymentsManager orders={orders} error={ordersError} onReload={load} />
        ) : tab === 'stats' ? (
          <StatsPanel />
        ) : tab === 'categories' ? (
          <CategoriesManager products={products} onChanged={() => load({ silent: true })} />
        ) : tab === 'discounts' ? (
          <DiscountsManager />
        ) : tab === 'settings' ? (
          <StoreSettingsManager />
        ) : tab === 'admins' ? (
          <AdminsManager />
        ) : (
          <TelegramManager />
        )}
      </div>

      {showForm && (
        <ProductForm
          product={editing}
          categories={categories}
          onCategoryCreated={() => load({ silent: true })}
          onClose={() => {
            setShowForm(false);
            setEditing(null);
          }}
          onSaved={() => {
            setShowForm(false);
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function TabBtn({ active, onClick, children, icon }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-2 px-4 h-12 text-sm font-bold border-b-2 transition-colors whitespace-nowrap ${
        active ? 'border-nova text-nova' : 'border-transparent text-muted-foreground hover:text-ghost'
      }`}
    >
      {icon} {children}
    </button>
  );
}

/* ---------------- PRODUCTS (FIRESTORE) ---------------- */
function ProductsManager({ products, categories = [], error, onEdit, onDuplicate, onProductMutated, onReload }) {
  const [filter, setFilter] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [showDeleted, setShowDeleted] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [actionMsg, setActionMsg] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [menuOpenId, setMenuOpenId] = useState(null);
  const [menuCustomOpen, setMenuCustomOpen] = useState(false);
  const [menuCustomName, setMenuCustomName] = useState('');
  const [extraCats, setExtraCats] = useState([]);

  useEffect(() => {
    setExtraCats([]);
  }, [categories]);

  useEffect(() => {
    if (!menuOpenId) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setMenuOpenId(null);
        setMenuCustomOpen(false);
        setMenuCustomName('');
      }
    };
    const onClickOutside = (e) => {
      if (!e.target.closest?.('[data-cat-menu-root]')) {
        setMenuOpenId(null);
        setMenuCustomOpen(false);
        setMenuCustomName('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onClickOutside);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onClickOutside);
    };
  }, [menuOpenId]);

  const mergedCategories = [...categories, ...extraCats];
  const fullCategoryList = mergeWithDefaultCategories(mergedCategories, { includeOther: true });
  const quickMenuEntries = fullCategoryList.map((c) => ({
    key: c.id || c.slug,
    name: c.isOther ? `${c.name} (...)` : c.name,
    slug: c.slug,
    exists: !c.isVirtualDefault,
    isDefaultOrOther: Boolean(c.isVirtualDefault || c.isOther || DEFAULT_CATEGORY_OPTIONS.some((d) => d.slug === c.slug)),
    catObj: c,
  }));

  const assignCategory = async (p, entry) => {
    if (busyId === p.id) return;
    setBusyId(p.id);
    setActionMsg(null);
    try {
      let targetSlug = '';
      let targetLabel = 'بدون دسته‌بندی';
      if (entry) {
        if (entry.exists || entry.isDefaultOrOther) {
          targetSlug = entry.slug || entry.catObj?.id || '';
          targetLabel = entry.name;
        } else {
          const created = await categoriesService.createCategory({
            name: entry.name,
            slug: entry.slug,
            active: true,
            sortOrder: (mergedCategories.length + 1) * 10,
          });
          setExtraCats((prev) => [...prev, created]);
          targetSlug = created.slug;
          targetLabel = created.name;
        }
      }
      await productsService.setProductCategory(p.id, targetSlug);
      setMenuOpenId(null);
      setMenuCustomOpen(false);
      setMenuCustomName('');
      setActionMsg({
        ok: true,
        text: entry
          ? `محصول «${p.name}» در دسته‌بندی «${targetLabel}» قرار گرفت.`
          : `دسته‌بندی محصول «${p.name}» حذف شد.`,
      });
      await onReload?.();
    } catch (err) {
      setActionMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId(null);
    }
  };

  const assignCustomCategory = async (p) => {
    const cleanName = menuCustomName.trim();
    if (!cleanName || busyId === p.id) return;
    const computedSlug = slugifyCategory(cleanName);
    const existingMatch = mergedCategories.find(
      (c) => !c.deleted && String(c.slug || '').toLowerCase() === String(computedSlug || '').toLowerCase()
    );
    if (existingMatch) {
      await assignCategory(p, {
        name: existingMatch.name,
        slug: existingMatch.slug,
        exists: true,
        catObj: existingMatch,
      });
      return;
    }
    await assignCategory(p, {
      name: cleanName,
      slug: computedSlug,
      exists: false,
    });
  };

  const deletedCount = products.filter((p) => p.deleted).length;

  const list = products.filter((p) => {
    if (!showDeleted && p.deleted) return false;
    if (catFilter === '__none__') {
      if (String(p.categoryId || p.category || '').trim()) return false;
    } else if (catFilter) {
      if (!matchProductCategory(p, catFilter, categories)) return false;
    }
    if (!filter) return true;
    const q = filter.toLowerCase();
    const matchedCat = findCategoryForProduct(p, categories);
    return (
      p.name?.toLowerCase().includes(q) ||
      p.code?.toLowerCase().includes(q) ||
      p.categoryId?.toLowerCase().includes(q) ||
      matchedCat?.name?.toLowerCase().includes(q)
    );
  });

  const confirmDelete = async (p) => {
    if (busyId === p.id) return;
    setBusyId(p.id);
    setActionMsg(null);
    try {
      const res = await productsService.deleteProduct(p.id);
      setConfirmDeleteId(null);
      onProductMutated?.(p.id, res?.mode || 'hard_deleted');
      setActionMsg({
        ok: true,
        text:
          res?.message ||
          (res?.mode === 'soft_deleted'
            ? `محصول «${p.name}» به دلیل وجود سابقه سفارش به‌صورت ایمن آرشیو شد.`
            : `محصول «${p.name}» با موفقیت حذف شد.`),
      });
      onReload?.();
    } catch (err) {
      setActionMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId(null);
    }
  };

  const restore = async (p) => {
    setBusyId(p.id);
    setActionMsg(null);
    try {
      await productsService.restoreProduct(p.id);
      setActionMsg({ ok: true, text: `محصول «${p.name}» در حالت غیرفعال بازیابی شد.` });
      onReload();
    } catch (err) {
      setActionMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId(null);
    }
  };

  const toggle = async (p) => {
    setBusyId(p.id);
    setActionMsg(null);
    try {
      await productsService.setProductActive(p.id, !p.active);
      onReload();
    } catch (err) {
      setActionMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId(null);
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
      <div className="flex flex-wrap gap-3 items-center">
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="جستجو با نام، کد SKU یا دسته..."
          className="flex-1 min-w-[200px] h-11 bg-card border border-border px-3 text-sm focus:border-nova outline-none"
        />
        <select
          value={catFilter}
          onChange={(e) => setCatFilter(e.target.value)}
          className="h-11 bg-card border border-border px-3 text-xs text-ghost focus:border-nova outline-none"
        >
          <option value="">همه دسته‌بندی‌ها</option>
          <option value="__none__">بدون دسته‌بندی</option>
          {fullCategoryList.map((c) => (
            <option key={c.id || c.slug} value={c.slug || c.id}>
              {c.isOther ? `${c.name} (...)` : c.name}
            </option>
          ))}
        </select>
        {deletedCount > 0 && (
          <button
            type="button"
            onClick={() => setShowDeleted((v) => !v)}
            className="h-11 px-4 border border-border text-xs text-muted-foreground hover:border-nova hover:text-nova"
          >
            {showDeleted ? 'پنهان کردن حذف‌شده‌ها' : `آرشیو حذف‌شده‌ها (${deletedCount})`}
          </button>
        )}
        <button
          type="button"
          onClick={() => onEdit(null)}
          className="h-11 px-5 bg-nova text-white font-bold flex items-center gap-2 clip-speed hover:scale-105 transition-transform"
        >
          <Plus size={18} /> محصول جدید
        </button>
      </div>

      {actionMsg && (
        <div
          className={`flex items-start gap-2 text-xs p-3 border ${
            actionMsg.ok
              ? 'border-green-500/40 text-green-400 bg-green-500/5'
              : 'border-sport/40 text-sport bg-sport/5'
          }`}
        >
          {actionMsg.ok ? <CheckCircle2 size={15} className="shrink-0 mt-0.5" /> : <AlertTriangle size={15} className="shrink-0 mt-0.5" />}
          <span>{actionMsg.text}</span>
        </div>
      )}

      <div className="border border-border">
        {list.length === 0 ? (
          <div className="p-10 text-center">
            <p className="font-mono-tech text-xs text-muted-foreground">NO PRODUCTS</p>
            <p className="text-sm text-muted-foreground mt-2">
              {filter ? 'محصولی با این جستجو یافت نشد.' : 'هنوز محصولی در Firestore ثبت نشده است.'}
            </p>
          </div>
        ) : (
          list.map((p) => {
            const stockTotal = totalStock(p);
            const variantCount = Array.isArray(p.variants) ? p.variants.length : 0;
            const hasSale = p.salePrice != null && p.salePrice > 0 && p.salePrice < p.price;
            const suspiciousPrice = isSuspiciousLegacyPrice(p.price);
            const missingChart = Array.isArray(p.sizes) && p.sizes.length > 0 && !hasValidSizeChart(p);
            const matchedCat = findCategoryForProduct(p, categories);
            const hasCategory = Boolean(String(p.categoryId || p.category || '').trim());
            return (
              <div
                key={p.id}
                className={`p-3 border-b border-border last:border-0 hover:bg-card/40 ${
                  p.deleted ? 'opacity-65' : ''
                }`}
              >
                <div className="flex flex-wrap items-center gap-3">
                  <div className="w-12 h-12 bg-card border border-border overflow-hidden shrink-0 grid place-items-center">
                    {p.images?.[0] ? (
                      <SmartImage src={p.images[0]} alt={p.name} width={120} className="w-full h-full object-cover" />
                    ) : (
                      <ImageIcon size={16} className="text-muted-foreground" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold truncate">{p.name}</span>
                      {matchedCat ? (
                        <span className="text-[10px] px-2 py-0.5 border border-nova/40 bg-nova/10 text-nova">
                          {matchedCat.name}
                        </span>
                      ) : !hasCategory ? (
                        <span className="text-[10px] px-2 py-0.5 border border-border text-muted-foreground">
                          بدون دسته‌بندی
                        </span>
                      ) : (
                        <span className="text-[10px] font-mono-tech px-2 py-0.5 border border-amber-400/50 text-amber-300">
                          {p.categoryId}
                        </span>
                      )}
                      {suspiciousPrice && (
                        <span className="text-[10px] font-bold px-2 py-0.5 border border-amber-400/70 bg-amber-500/15 text-amber-300">
                          ⚠️ نیاز به بررسی قیمت
                        </span>
                      )}
                      {missingChart && (
                        <span className="text-[10px] font-bold px-2 py-0.5 border border-sport/60 bg-sport/10 text-sport">
                          ⚠️ جدول سایزبندی تکمیل نشده
                        </span>
                      )}
                    </div>
                    <div className="font-mono-tech text-xs text-muted-foreground flex flex-wrap gap-x-2 gap-y-0.5">
                      <span>{p.code}</span>
                      <span>·</span>
                      {hasSale ? (
                        <span>
                          <span className="text-nova">{formatPrice(p.salePrice)}</span>{' '}
                          <span className="line-through opacity-60">{formatPrice(p.price)}</span>
                        </span>
                      ) : (
                        <span className={suspiciousPrice ? 'text-amber-300 font-bold' : ''}>{formatPrice(p.price)}</span>
                      )}
                      <span>·</span>
                      <span className={stockTotal === 0 ? 'text-sport' : ''}>
                        موجودی کل: {stockTotal.toLocaleString('fa-IR')}
                      </span>
                      {variantCount > 0 && (
                        <>
                          <span>·</span>
                          <span>{variantCount.toLocaleString('fa-IR')} تنوع</span>
                        </>
                      )}
                      {p.colors?.length > 0 && (
                        <>
                          <span>·</span>
                          <span>{p.colors.join('، ')}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto sm:justify-end">
                    {p.deleted ? (
                      <>
                        <span className="text-[10px] font-mono-tech px-2 py-1 border border-sport text-sport">
                          آرشیوشده
                        </span>
                        <button
                          type="button"
                          disabled={busyId === p.id}
                          onClick={() => restore(p)}
                          className="text-xs px-3 h-10 border border-nova text-nova hover:bg-nova/10 flex items-center gap-1.5 disabled:opacity-50"
                        >
                          <RotateCcw size={14} /> بازیابی
                        </button>
                        <button
                          type="button"
                          disabled={busyId === p.id}
                          onClick={() => setConfirmDeleteId(confirmDeleteId === p.id ? null : p.id)}
                          className="w-10 h-10 grid place-items-center border border-border hover:border-sport text-sport disabled:opacity-50"
                          aria-label="حذف کامل محصول آرشیوشده"
                          title="بررسی و حذف کامل محصول"
                        >
                          <Trash2 size={15} />
                        </button>
                      </>
                    ) : (
                      <>
                        <span
                          className={`text-[10px] font-mono-tech px-2 py-1 border ${
                            p.active
                              ? 'border-green-500 text-green-400'
                              : 'border-muted-foreground text-muted-foreground'
                          }`}
                        >
                          {p.active ? 'منتشرشده' : 'پیش‌نویس'}
                        </span>
                        <button
                          type="button"
                          disabled={busyId === p.id}
                          onClick={() => toggle(p)}
                          className="text-xs px-3 h-10 border border-border hover:border-nova disabled:opacity-50"
                        >
                          {p.active ? 'عدم انتشار' : 'انتشار'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onDuplicate?.(p)}
                          className="w-10 h-10 grid place-items-center border border-border hover:border-nova text-ghost hover:text-nova transition-colors"
                          aria-label="کپی محصول"
                          title="کپی محصول برای ثبت سریع مدل مشابه"
                        >
                          <Copy size={15} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onEdit(p)}
                          className="w-10 h-10 grid place-items-center border border-border hover:border-nova text-nova"
                          aria-label="ویرایش محصول"
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          type="button"
                          disabled={busyId === p.id}
                          onClick={() => setConfirmDeleteId(confirmDeleteId === p.id ? null : p.id)}
                          className="w-10 h-10 grid place-items-center border border-border hover:border-sport text-sport disabled:opacity-50"
                          aria-label="حذف محصول"
                        >
                          <Trash2 size={15} />
                        </button>
                        <div className="relative" data-cat-menu-root="true">
                          <button
                            type="button"
                            disabled={busyId === p.id}
                            onClick={() => {
                              const nextOpen = menuOpenId === p.id ? null : p.id;
                              setMenuOpenId(nextOpen);
                              setMenuCustomOpen(false);
                              setMenuCustomName('');
                            }}
                            className={`w-10 h-10 grid place-items-center border transition-colors disabled:opacity-50 ${
                              menuOpenId === p.id
                                ? 'border-nova text-nova bg-nova/10'
                                : 'border-border text-ghost hover:border-nova hover:text-nova'
                            }`}
                            aria-label="انتقال سریع به دسته‌بندی"
                            title="دسته‌بندی / سایر گزینه‌ها (⋮)"
                          >
                            {busyId === p.id ? <Loader2 size={15} className="animate-spin" /> : <MoreVertical size={16} />}
                          </button>
                          {menuOpenId === p.id && (
                            <div
                              className="absolute left-0 top-11 z-50 w-60 bg-background border border-nova/50 shadow-2xl p-1.5 space-y-1"
                              role="menu"
                            >
                              <div className="px-2 py-1.5 text-[10px] font-bold text-nova border-b border-border/70">
                                انتقال سریع به دسته‌بندی
                              </div>
                              <div className="max-h-60 overflow-y-auto space-y-0.5 py-0.5">
                                {quickMenuEntries.map((entry) => {
                                  const isCurrent =
                                    String(p.categoryId || '').toLowerCase() === String(entry.slug || '').toLowerCase() ||
                                    (entry.catObj?.id && String(p.categoryId || '') === String(entry.catObj.id));
                                  return (
                                    <button
                                      key={entry.key}
                                      type="button"
                                      role="menuitem"
                                      onClick={() => assignCategory(p, entry)}
                                      className={`w-full px-2 py-1.5 text-right text-xs flex items-center gap-2 transition-colors ${
                                        isCurrent
                                          ? 'bg-nova/15 text-nova font-bold'
                                          : 'text-ghost hover:bg-card'
                                      }`}
                                    >
                                      <CategoryVisual category={entry.catObj || entry} width={60} className="w-6 h-6 border border-border shrink-0" />
                                      <span className="flex-1 truncate">{entry.name}</span>
                                      {!entry.exists && !entry.isDefaultOrOther && (
                                        <span className="text-[9px] text-muted-foreground shrink-0">ساخت و انتقال</span>
                                      )}
                                      {isCurrent && <Check size={13} className="text-nova shrink-0" />}
                                    </button>
                                  );
                                })}
                              </div>
                              <div className="border-t border-border/70 pt-1 space-y-1">
                                {menuCustomOpen ? (
                                  <div className="p-1.5 space-y-1.5 bg-card/50 border border-border">
                                    <input
                                      value={menuCustomName}
                                      onChange={(e) => setMenuCustomName(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          assignCustomCategory(p);
                                        }
                                      }}
                                      placeholder="نام دسته جدید..."
                                      autoFocus
                                      className="w-full h-8 bg-background border border-border px-2 text-xs focus:border-nova outline-none"
                                    />
                                    <div className="flex gap-1.5">
                                      <button
                                        type="button"
                                        disabled={!menuCustomName.trim() || busyId === p.id}
                                        onClick={() => assignCustomCategory(p)}
                                        className="flex-1 h-7 bg-nova text-white text-[11px] font-bold disabled:opacity-40"
                                      >
                                        ثبت و انتقال
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setMenuCustomOpen(false);
                                          setMenuCustomName('');
                                        }}
                                        className="h-7 px-2 border border-border text-[11px] text-muted-foreground"
                                      >
                                        لغو
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setMenuCustomOpen(true)}
                                    className="w-full px-2 py-1.5 text-right text-xs text-nova hover:bg-nova/10 flex items-center gap-2 font-bold"
                                  >
                                    <FolderPlus size={13} />
                                    <span>دیگر / دسته جدید...</span>
                                  </button>
                                )}
                                {hasCategory && (
                                  <button
                                    type="button"
                                    onClick={() => assignCategory(p, null)}
                                    className="w-full px-2 py-1.5 text-right text-[11px] text-muted-foreground hover:text-sport hover:bg-sport/5"
                                  >
                                    حذف دسته‌بندی فعلی
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {confirmDeleteId === p.id && (
                  <div className="mt-3 pt-3 border-t border-border flex flex-wrap items-center justify-between gap-3 bg-sport/5 px-3 py-2.5">
                    <div className="text-xs text-ghost space-y-1 min-w-0">
                      <div>
                        آیا از حذف محصول <strong>«{p.name}»</strong>{' '}
                        <span className="font-mono-tech text-nova" dir="ltr">({p.code})</span> مطمئن هستید؟
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        در صورت نداشتن سابقه سفارش، محصول و تنوع‌های آن به‌طور کامل حذف می‌شوند؛ در صورت وجود سابقه سفارش، برای حفظ تاریخچه سفارش‌ها به‌صورت ایمن آرشیو خواهد شد.
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={busyId === p.id}
                        onClick={() => confirmDelete(p)}
                        className="h-10 px-4 bg-sport text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {busyId === p.id && <Loader2 size={13} className="animate-spin" />}
                        {busyId === p.id ? 'در حال حذف...' : 'تأیید حذف'}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === p.id}
                        onClick={() => setConfirmDeleteId(null)}
                        className="h-10 px-3 border border-border text-xs disabled:opacity-50"
                      >
                        انصراف
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/* ---------------- ORDERS (FIRESTORE + ATOMIC STOCK RELEASE + TELEGRAM) ---------------- */
function OrdersManager({ orders, error, onReload }) {
  const [q, setQ] = useState('');
  const [stageFilter, setStageFilter] = useState('all');
  const [payFilter, setPayFilter] = useState('all');
  const [editId, setEditId] = useState(null);
  const [payConfirmId, setPayConfirmId] = useState(null);
  const [payDraft, setPayDraft] = useState({
    paymentRef: '',
    verificationMethod: 'manual_bank_account_check',
    bankCreditVerified: false,
    note: '',
  });
  const [rejectReqId, setRejectReqId] = useState(null);
  const [rejectReqReason, setRejectReqReason] = useState('');
  const [shipOpenId, setShipOpenId] = useState(null);
  const [shipDraft, setShipDraft] = useState({ carrier: 'post', trackingCode: '' });
  const [cancelConfirmId, setCancelConfirmId] = useState(null);
  const [cancelReason, setCancelReason] = useState('');
  const [historyOpenId, setHistoryOpenId] = useState(null);
  const [diagOpenId, setDiagOpenId] = useState(null);
  const [diagBusyId, setDiagBusyId] = useState('');
  const [diagResults, setDiagResults] = useState(/** @type {Record<string, any>} */ ({}));
  const [diagLastFailures, setDiagLastFailures] = useState(/** @type {Record<string, any>} */ ({}));
  const [diagErrors, setDiagErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [draft, setDraft] = useState(/** @type {Record<string, any>} */ ({}));
  const [busyId, setBusyId] = useState('');
  const [pdfBusyId, setPdfBusyId] = useState('');
  const [releasingExpired, setReleasingExpired] = useState(false);
  const [actionMsg, setActionMsg] = useState(null);
  const [tgStatuses, setTgStatuses] = useState(/** @type {Record<string, any>} */ ({}));
  const [resendPayBusyId, setResendPayBusyId] = useState('');
  const storeSettings = useStoreSettings();

  const orderIdsKey = orders
    .filter((o) => !['rejected', 'cancelled', 'expired'].includes(normalizeOrderStatus(o.status)))
    .slice(0, 100)
    .map((o) => o.id)
    .join(',');

  useEffect(() => {
    const ids = orderIdsKey ? orderIdsKey.split(',').filter(Boolean) : [];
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
  }, [orderIdsKey]);

  const TG_STATE_META = {
    sent: { label: 'پیام پرداخت: ارسال‌شده', cls: 'border-green-500/50 text-green-400 bg-green-500/10' },
    pending: { label: 'پیام پرداخت: در انتظار ارسال', cls: 'border-amber-400/50 text-amber-300 bg-amber-500/10' },
    failed: { label: 'پیام پرداخت: ناموفق', cls: 'border-sport/60 text-sport bg-sport/10' },
    customer_not_linked: { label: 'پیام پرداخت: مشتری متصل نشده', cls: 'border-border text-muted-foreground bg-card/40' },
  };

  const handleResendPaymentRequest = async (o, forceResend = false) => {
    if (resendPayBusyId) return;
    setResendPayBusyId(o.id);
    setActionMsg(null);
    try {
      const res = await telegramService.resendPaymentRequest(o.id, { forceResend });
      const ids = orderIdsKey ? orderIdsKey.split(',').filter(Boolean) : [o.id];
      const fresh = await telegramService.getOrdersTelegramStatus(ids.includes(o.id) ? ids : [o.id, ...ids]);
      if (fresh?.ok && fresh?.statuses) setTgStatuses(fresh.statuses);
      if (res?.state === 'sent') {
        setActionMsg({
          ok: true,
          text: res.duplicate
            ? `پیام درخواست پرداخت سفارش ${o.orderCode} قبلاً ارسال شده بود (جلوگیری از ارسال تکراری).`
            : `پیام درخواست پرداخت و اطلاعات کارت سفارش ${o.orderCode} با موفقیت به تلگرام مشتری ارسال شد.`,
        });
      } else if (res?.state === 'customer_not_linked') {
        setActionMsg({
          ok: false,
          text: res.message || `مشتری سفارش ${o.orderCode} هنوز به ربات تلگرام متصل نشده است.`,
        });
      } else {
        setActionMsg({
          ok: false,
          text: res?.errorMessageFa || res?.message || `ارسال مجدد پیام پرداخت سفارش ${o.orderCode} ناموفق بود.`,
        });
      }
    } catch (err) {
      setActionMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setResendPayBusyId('');
    }
  };

  const loadOrderApproveDiagnostic = async (orderId, traceId = '') => {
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

  const handleDownloadInvoice = async (o) => {
    if (pdfBusyId) return;
    setPdfBusyId(o.id);
    setActionMsg(null);
    try {
      await downloadOrderInvoicePdf({
        order: o,
        settings: storeSettings,
        includeCustomerPii: true,
      });
    } catch (err) {
      setActionMsg({
        ok: false,
        text: err?.message || 'صدور فاکتور PDF ناموفق بود. لطفاً دوباره تلاش کنید.',
      });
    } finally {
      setPdfBusyId('');
    }
  };

  const SELECTABLE_STATUSES = [
    'awaiting_payment',
    'ready_for_shipping',
    'handed_to_carrier',
    'in_transit',
    'delivered',
    'cancelled',
  ];
  const UNPAID_BLOCKED = new Set(['paid', 'ready_for_shipping', 'handed_to_carrier', 'in_transit', 'delivered']);
  const TERMINAL_STATUSES = new Set(['rejected', 'cancelled', 'expired']);

  const now = Date.now();
  const expiredUnpaidCount = orders.filter((o) => {
    const st = normalizeOrderStatus(o.status);
    if (o.paymentStatus === 'paid' || TERMINAL_STATUSES.has(st) || st === 'awaiting_admin_confirmation') return false;
    if (o.stockReleased || !o.stockReserved) return false;
    const exp = Date.parse(o.reservationExpiresAt || '');
    return Number.isFinite(exp) && exp <= now;
  }).length;

  const handleReleaseExpired = async () => {
    setReleasingExpired(true);
    setActionMsg(null);
    try {
      const res = await ordersService.releaseExpiredReservations();
      setActionMsg({
        ok: true,
        text:
          res.releasedOrders > 0
            ? `${res.releasedOrders} سفارش منقضی لغو و موجودی آن‌ها بازگردانده شد.`
            : 'هیچ سفارش منقضی‌شده‌ای برای آزادسازی وجود نداشت.',
      });
      await onReload();
    } catch (err) {
      setActionMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setReleasingExpired(false);
    }
  };

  const handleApproveRequest = async (o) => {
    if (busyId) return;
    setBusyId(o.id);
    setActionMsg(null);
    try {
      const res = await ordersService.approveOrderRequest(o.id);
      const st = res.state || (res.customerNotified ? 'sent' : res.customerLinked ? 'failed' : 'customer_not_linked');
      const cardMsg =
        st === 'sent'
          ? res.duplicate
            ? ' موجودی کسر شد (پیام شماره کارت قبلاً به تلگرام مشتری ارسال شده بود).'
            : ' موجودی کسر شد و شماره کارت به تلگرام مشتری ارسال گردید.'
          : st === 'failed'
            ? ` موجودی کسر شد اما ارسال پیام تلگرام مشتری ناموفق بود${res.customerErrorMessageFa ? `: ${res.customerErrorMessageFa}` : ' (از دکمه ارسال مجدد پیام پرداخت استفاده کنید).'}`
            : ' موجودی کسر شد و وضعیت در انتظار واریز قرار گرفت (مشتری هنوز به ربات تلگرام متصل نشده است؛ به محض زدن Start، پیام پرداخت ارسال می‌شود).';
      setActionMsg({
        ok: st !== 'failed',
        text: `سفارش ${o.orderCode} تأیید شد.${cardMsg}`,
      });
      await onReload();
      const freshStatus = await telegramService.getOrdersTelegramStatus([o.id]).catch(() => null);
      if (freshStatus?.ok && freshStatus?.statuses) {
        setTgStatuses((prev) => ({ ...prev, ...freshStatus.statuses }));
      }
    } catch (err) {
      const dbg = err?.approvalDebug || null;
      if (dbg) {
        setDiagLastFailures((prev) => ({ ...prev, [o.id]: dbg }));
      }
      setActionMsg({ ok: false, text: friendlyError(err) });
      void loadOrderApproveDiagnostic(o.id, dbg?.traceId || '');
    } finally {
      setBusyId('');
    }
  };

  const handleRejectRequest = async (o) => {
    if (busyId) return;
    const reason = rejectReqReason.trim() || 'عدم موجودی سایز یا کالای درخواستی';
    setBusyId(o.id);
    setActionMsg(null);
    try {
      const res = await ordersService.rejectOrderRequest(o.id, { reason });
      setRejectReqId(null);
      setRejectReqReason('');
      setActionMsg({
        ok: true,
        text: `درخواست ${o.orderCode} رد شد.${res.customerNotified ? ' پیام اطلاع‌رسانی به تلگرام مشتری ارسال شد.' : ''}`,
      });
      await onReload();
    } catch (err) {
      setActionMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId('');
    }
  };

  const handleStatusChange = async (o, nextStatus) => {
    if (nextStatus === 'cancelled') {
      setCancelConfirmId(o.id);
      setCancelReason('');
      return;
    }
    if (UNPAID_BLOCKED.has(nextStatus) && o.paymentStatus !== 'paid') {
      setActionMsg({
        ok: false,
        text: 'سفارش پرداخت‌نشده قابل آماده‌سازی یا تحویل به شرکت حمل نیست. ابتدا پرداخت واقعی را تأیید کنید.',
      });
      return;
    }
    const hasValidTracking = Boolean(String(o.carrier || '').trim() && String(o.trackingCode || '').trim().length >= 6);
    if (nextStatus === 'handed_to_carrier' || (nextStatus === 'in_transit' && !hasValidTracking)) {
      setShipOpenId(o.id);
      setShipDraft({
        carrier: o.shippingMethod === 'tipax' ? 'tipax' : 'post',
        trackingCode: o.trackingCode || '',
      });
      setActionMsg({
        ok: false,
        text: 'برای ثبت تحویل به شرکت حمل، ابتدا شرکت حمل (پست/تیپاکس) و کد رهگیری واقعی را در فرم زیر ثبت کنید تا کد رهگیری به تلگرام مشتری ارسال شود.',
      });
      return;
    }
    setBusyId(o.id);
    setActionMsg(null);
    try {
      const res = await ordersService.updateOrderFulfillment(o.id, { status: nextStatus });
      const extra = nextStatus === 'handed_to_carrier'
        ? (res.telegramNotified ? ' (اعلان ارسال به تلگرام نیز فرستاده شد)' : ' (ذخیره شد؛ اعلان تلگرام ارسال نشد)')
        : '';
      setActionMsg({ ok: true, text: `وضعیت سفارش ${o.orderCode} به‌روزرسانی شد.${extra}` });
      await onReload();
    } catch (err) {
      setActionMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId('');
    }
  };

  const handleConfirmPayment = async (o) => {
    const cleanRef = String(payDraft.paymentRef || '').trim();
    if (!payDraft.bankCreditVerified) {
      setActionMsg({
        ok: false,
        text: 'ابتدا باید تیک تأیید مشاهده واقعی واریز در حساب بانکی فروشگاه را بزنید.',
      });
      return;
    }
    if (cleanRef.replace(/[^a-zA-Z0-9]/g, '').length < 4) {
      setActionMsg({
        ok: false,
        text: 'وارد کردن شماره پیگیری / ارجاع بانکی معتبر (حداقل ۴ کاراکتر) الزامی است.',
      });
      return;
    }
    setBusyId(o.id);
    setActionMsg(null);
    try {
      const res = await ordersService.confirmOrderPayment(o.id, {
        paymentRef: cleanRef,
        verificationMethod: payDraft.verificationMethod || 'manual_bank_account_check',
        bankCreditVerified: true,
        note: payDraft.note,
      });
      setPayConfirmId(null);
      setPayDraft({
        paymentRef: '',
        verificationMethod: 'manual_bank_account_check',
        bankCreditVerified: false,
        note: '',
      });
      const custPart = res.customerNotified
        ? ' پیام تأیید پرداخت به تلگرام مشتری ارسال شد.'
        : res.customerLinked
          ? ' (خطا در ارسال پیام تأیید به تلگرام مشتری؛ مشتری متصل است.)'
          : ' (مشتری هنوز به بات تلگرام متصل نشده است.)';
      setActionMsg({
        ok: true,
        text: `پرداخت سفارش ${o.orderCode} تأیید شد و مهلت ۲۴ ساعته ارسال آغاز گردید.${custPart}`,
      });
      await onReload();
    } catch (err) {
      setActionMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId('');
    }
  };

  const handleShipOrder = async (o) => {
    const trackingCode = String(shipDraft.trackingCode || '').trim();
    if (!trackingCode) {
      setActionMsg({ ok: false, text: 'وارد کردن کد رهگیری واقعی مرسوله الزامی است.' });
      return;
    }
    setBusyId(o.id);
    setActionMsg(null);
    try {
      const res = await ordersService.updateOrderFulfillment(o.id, {
        status: 'handed_to_carrier',
        carrier: shipDraft.carrier,
        trackingCode,
      });
      setShipOpenId(null);
      setShipDraft({ carrier: 'post', trackingCode: '' });
      const custPart = res.customerNotified
        ? ' کد رهگیری و لینک پیگیری به تلگرام مشتری ارسال شد.'
        : ' (ذخیره شد؛ مشتری به ربات تلگرام متصل نبود.)';
      setActionMsg({
        ok: true,
        text: `تحویل واقعی سفارش ${o.orderCode} به ${res.carrier || shipDraft.carrier} ثبت شد.${custPart}`,
      });
      await onReload();
    } catch (err) {
      setActionMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId('');
    }
  };

  const handleCancelOrder = async (o) => {
    setBusyId(o.id);
    setActionMsg(null);
    try {
      const res = await ordersService.cancelOrderAndReleaseStock(o.id, {
        reason: cancelReason.trim() || 'لغو توسط مدیر فروشگاه',
      });
      setCancelConfirmId(null);
      setCancelReason('');
      setActionMsg({
        ok: true,
        text: res.released
          ? `سفارش ${o.orderCode} لغو و موجودی اقلام آن با موفقیت به انبار بازگردانده شد.`
          : `سفارش ${o.orderCode} لغو شد.`,
      });
      await onReload();
    } catch (err) {
      setActionMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId('');
    }
  };

  const openEdit = (o) => {
    setEditId(o.id);
    setDraft({
      shipping_cost: o.shippingCost ?? '',
      carrier: o.carrier || '',
      tracking_code: o.trackingCode || '',
      notes: o.notes || '',
    });
  };

  const saveShipping = async (o) => {
    const rawShip = String(draft.shipping_cost ?? '').trim();
    const parsedShip = rawShip === '' ? { ok: true, value: 0 } : parseTomanInput(rawShip, { allowZero: true, fieldLabel: 'هزینه ارسال' });
    if (!parsedShip.ok) {
      setActionMsg({ ok: false, text: parsedShip.error });
      return;
    }
    setBusyId(o.id);
    setActionMsg(null);
    try {
      await ordersService.updateOrderFulfillment(o.id, {
        shippingCost: parsedShip.value,
        carrier: draft.carrier || '',
        trackingCode: draft.tracking_code || '',
        notes: draft.notes || '',
      });
      setEditId(null);
      setActionMsg({ ok: true, text: `اطلاعات ارسال و یادداشت سفارش ${o.orderCode} ذخیره شد.` });
      await onReload();
    } catch (err) {
      setActionMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId('');
    }
  };

  const handleResendTelegram = async (o) => {
    setBusyId(o.id);
    setActionMsg(null);
    try {
      const res = await telegramService.resendOrderNotification(o.id);
      if (res?.ok) {
        const msgIdPart = res.message_id ? ` (message_id: ${res.message_id})` : '';
        setActionMsg({
          ok: true,
          text: `اعلان کامل سفارش ${o.orderCode} مجدداً به تلگرام مدیریت ارسال شد${msgIdPart}.`,
        });
      } else {
        setActionMsg({
          ok: false,
          text: res?.message || res?.error || 'ارسال مجدد اعلان تلگرام ناموفق بود.',
        });
      }
    } catch (err) {
      setActionMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId('');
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

  const stageMatch = (o, key) => {
    const st = normalizeOrderStatus(o.status);
    if (key === 'all') return true;
    if (key === 'awaiting_admin_confirmation') return st === 'awaiting_admin_confirmation';
    if (key === 'awaiting_payment') return ['awaiting_payment', 'payment_under_review', 'payment_rejected'].includes(st);
    if (key === 'ready_for_shipping') return st === 'ready_for_shipping' || st === 'paid';
    if (key === 'shipping') return st === 'handed_to_carrier' || st === 'in_transit';
    if (key === 'delivered') return st === 'delivered';
    if (key === 'closed') return TERMINAL_STATUSES.has(st);
    return st === key;
  };

  const stageCounts = {
    all: orders.length,
    awaiting_admin_confirmation: orders.filter((o) => stageMatch(o, 'awaiting_admin_confirmation')).length,
    awaiting_payment: orders.filter((o) => stageMatch(o, 'awaiting_payment')).length,
    ready_for_shipping: orders.filter((o) => stageMatch(o, 'ready_for_shipping')).length,
    shipping: orders.filter((o) => stageMatch(o, 'shipping')).length,
    delivered: orders.filter((o) => stageMatch(o, 'delivered')).length,
    closed: orders.filter((o) => stageMatch(o, 'closed')).length,
  };

  const list = orders.filter((o) => {
    if (!stageMatch(o, stageFilter)) return false;
    if (payFilter !== 'all' && o.paymentStatus !== payFilter) return false;
    if (!q.trim()) return true;
    const term = q.trim().toLowerCase();
    return (
      o.customerName?.toLowerCase().includes(term) ||
      o.phone?.includes(term) ||
      o.orderCode?.toLowerCase().includes(term)
    );
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {[
          { key: 'all', label: `همه (${stageCounts.all})` },
          { key: 'awaiting_admin_confirmation', label: `در انتظار تأیید موجودی (${stageCounts.awaiting_admin_confirmation})` },
          { key: 'awaiting_payment', label: `در انتظار واریز / رسید (${stageCounts.awaiting_payment})` },
          { key: 'ready_for_shipping', label: `آماده ارسال (${stageCounts.ready_for_shipping})` },
          { key: 'shipping', label: `تحویل به حمل (${stageCounts.shipping})` },
          { key: 'delivered', label: `تکمیل‌شده (${stageCounts.delivered})` },
          { key: 'closed', label: `رد / لغو / منقضی (${stageCounts.closed})` },
        ].map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setStageFilter(item.key)}
            className={`h-9 px-3 text-xs font-bold border transition-colors ${
              stageFilter === item.key
                ? 'border-nova text-nova bg-nova/10'
                : 'border-border text-muted-foreground hover:border-ghost'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-3 items-center">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="جستجو با کد سفارش، نام مشتری یا شماره تماس..."
          className="flex-1 min-w-[220px] h-11 bg-card border border-border px-3 text-sm focus:border-nova outline-none"
        />
        <select
          value={payFilter}
          onChange={(e) => setPayFilter(e.target.value)}
          className="h-11 bg-card border border-border px-3 text-xs focus:border-nova outline-none"
        >
          <option value="all">همه وضعیت‌های پرداخت</option>
          <option value="unpaid">در انتظار پرداخت</option>
          <option value="pending_verification">در انتظار تأیید واریز بانکی</option>
          <option value="receipt_received">رسید دریافت شده</option>
          <option value="under_review">در حال بررسی رسید</option>
          <option value="paid">پرداخت‌شده</option>
          <option value="rejected">رسید رد شده</option>
          <option value="failed">پرداخت ناموفق</option>
          <option value="refunded">بازپرداخت‌شده</option>
        </select>
        <button
          type="button"
          disabled={releasingExpired}
          onClick={handleReleaseExpired}
          className={`h-11 px-4 border text-xs font-bold flex items-center gap-2 transition-colors ${
            expiredUnpaidCount > 0
              ? 'border-sport text-sport bg-sport/10 hover:bg-sport/20'
              : 'border-border text-muted-foreground hover:border-nova hover:text-nova'
          }`}
        >
          {releasingExpired ? <Loader2 size={14} className="animate-spin" /> : <Clock size={14} />}
          آزادسازی رزروهای منقضی ({expiredUnpaidCount})
        </button>
      </div>

      {actionMsg && (
        <div
          className={`flex items-start gap-2 text-xs p-3 border ${
            actionMsg.ok
              ? 'border-green-500/40 text-green-400 bg-green-500/5'
              : 'border-sport/40 text-sport bg-sport/5'
          }`}
        >
          {actionMsg.ok ? <CheckCircle2 size={15} className="shrink-0 mt-0.5" /> : <AlertTriangle size={15} className="shrink-0 mt-0.5" />}
          <span>{actionMsg.text}</span>
        </div>
      )}

      <div className="border border-border">
        {list.length === 0 ? (
          <div className="p-10 text-center">
            <p className="font-mono-tech text-xs text-muted-foreground">NO ORDERS</p>
            <p className="text-sm text-muted-foreground mt-2">سفارشی مطابق فیلتر انتخابی یافت نشد.</p>
          </div>
        ) : (
          list.map((o) => {
            const canonicalStatus = normalizeOrderStatus(o.status);
            const isAwaitingApproval = canonicalStatus === 'awaiting_admin_confirmation';
            const isClosedOrder = TERMINAL_STATUSES.has(canonicalStatus);
            const expMs = Date.parse(o.reservationExpiresAt || '');
            const isExpiredUnpaid =
              o.paymentStatus !== 'paid' &&
              !isAwaitingApproval &&
              !isClosedOrder &&
              Boolean(o.stockReserved) &&
              !o.stockReleased &&
              Number.isFinite(expMs) &&
              expMs <= now;
            const isBusy = busyId === o.id;
            const paidMs = o.paidAt ? Date.parse(o.paidAt) : NaN;
            const elapsedPaidHours = Number.isFinite(paidMs) ? (now - paidMs) / 3600000 : 0;
            const isPaidUnshipped =
              o.paymentStatus === 'paid' &&
              !['handed_to_carrier', 'in_transit', 'delivered'].includes(canonicalStatus) &&
              !isClosedOrder;
            const trackingUrl = o.trackingCode ? getCarrierTrackingUrl(o.carrier || o.shippingMethod) : '';

            return (
              <div key={o.id} className="p-4 border-b border-border last:border-0 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-sm">{o.customerName}</span>
                      <span className="font-mono-tech text-[11px] text-nova border border-nova px-2 py-0.5" dir="ltr">
                        {o.orderCode}
                      </span>
                      <span className={`text-[10px] font-mono-tech px-2 py-0.5 border ${STATUS_COLORS[canonicalStatus] || STATUS_COLORS[o.status] || 'border-border'}`}>
                        {STATUS_LABELS[canonicalStatus] || STATUS_LABELS[o.status] || o.status}
                      </span>
                      <span className={`text-[10px] font-mono-tech px-2 py-0.5 border ${PAYMENT_COLORS[o.paymentStatus] || 'border-border'}`}>
                        {PAYMENT_LABELS[o.paymentStatus] || o.paymentStatus}
                      </span>
                      {isPaidUnshipped && elapsedPaidHours >= 24 && (
                        <span className="text-[10px] font-mono-tech px-2 py-0.5 border border-sport text-sport bg-sport/10">
                          تأخیر ارسال بیش از ۲۴ ساعت
                        </span>
                      )}
                      {isPaidUnshipped && elapsedPaidHours >= 20 && elapsedPaidHours < 24 && (
                        <span className="text-[10px] font-mono-tech px-2 py-0.5 border border-amber-400 text-amber-300 bg-amber-500/10">
                          هشدار SLA ۲۰ ساعته
                        </span>
                      )}
                      {isExpiredUnpaid && (
                        <span className="text-[10px] font-mono-tech px-2 py-0.5 border border-sport text-sport bg-sport/10">
                          مهلت رزرو منقضی
                        </span>
                      )}
                      {o.stockReleased && (
                        <span className="text-[10px] font-mono-tech px-2 py-0.5 border border-border text-muted-foreground">
                          موجودی آزاد شده
                        </span>
                      )}
                      {!isAwaitingApproval && !isClosedOrder && o.paymentStatus !== 'paid' && (() => {
                        const tgs = tgStatuses[o.id];
                        const stateKey = tgs?.state || (o.telegramChatId ? 'pending' : 'customer_not_linked');
                        const meta = TG_STATE_META[stateKey] || TG_STATE_META.pending;
                        return (
                          <span
                            className={`text-[10px] font-mono-tech px-2 py-0.5 border ${meta.cls}`}
                            title={tgs?.lastError ? `کد خطا: ${tgs.lastError}` : undefined}
                          >
                            {meta.label}
                          </span>
                        );
                      })()}
                    </div>

                    <div className="font-mono-tech text-xs text-muted-foreground">
                      {o.phone} · {o.createdAt ? new Date(o.createdAt).toLocaleString('fa-IR') : '—'}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {o.address} {o.postalCode ? `· کد پستی: ${o.postalCode}` : ''}
                    </div>

                    {/* Structured order items */}
                    {Array.isArray(o.items) && o.items.length > 0 ? (
                      <div className="pt-1 space-y-1.5">
                        {o.items.map((it) => {
                          const fitFa = it.fit === 'snug' ? 'جذب' : it.fit === 'loose' ? 'آزاد' : it.fit === 'normal' ? 'معمولی' : '';
                          return (
                            <div key={it.id} className="flex items-center gap-2.5 border border-border/60 bg-card/40 p-2 text-xs">
                              <div className="w-9 h-9 bg-background border border-border overflow-hidden shrink-0 grid place-items-center">
                                {it.imageUrl ? (
                                  <SmartImage src={it.imageUrl} alt={it.productName} width={80} className="w-full h-full object-cover" />
                                ) : (
                                  <Package size={13} className="text-muted-foreground" />
                                )}
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="font-bold truncate">{it.productName}</div>
                                <div className="font-mono-tech text-[10px] text-muted-foreground">
                                  SKU: {it.variantSku || it.productCode} • سایز {it.size}{it.color ? ` • ${it.color}` : ''} • تعداد {it.quantity}
                                </div>
                                {(it.suggestedSize || fitFa || it.measurements) && (
                                  <div className="text-[10px] text-nova/90 mt-0.5">
                                    {it.suggestedSize ? `پیشنهاد سیستم: ${it.suggestedSize}` : ''}
                                    {it.suggestedSize && fitFa ? ' · ' : ''}
                                    {fitFa ? `فیت: ${fitFa}` : ''}
                                    {(it.suggestedSize || fitFa) && it.measurements ? ' · ' : ''}
                                    {it.measurements ? `اندازه‌ها: ${it.measurements}` : ''}
                                  </div>
                                )}
                              </div>
                              <div className="font-mono-tech text-xs text-nova shrink-0">
                                {formatPrice(it.lineTotal ?? (it.price * it.quantity))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : o.itemsSummary ? (
                      <div className="font-mono-tech text-xs text-nova">{o.itemsSummary}</div>
                    ) : null}

                    {o.measurements && (
                      <div className="text-xs text-ghost bg-nova/5 border border-nova/30 px-2.5 py-1.5 leading-relaxed">
                        <span className="font-bold text-nova">📐 اندازه‌های ثبت‌شده مشتری: </span>
                        {o.measurements}
                      </div>
                    )}
                    {o.rejectReason && (
                      <div className="text-xs text-sport bg-sport/10 border border-sport/40 px-2.5 py-1.5">
                        <span className="font-bold">علت رد درخواست: </span>
                        {o.rejectReason}
                      </div>
                    )}
                    {o.notes && (
                      <div className="text-xs text-ghost bg-card/40 border border-border/60 px-2.5 py-1.5">
                        یادداشت: {o.notes}
                      </div>
                    )}

                    <div className="font-mono-tech text-[11px] text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 pt-1">
                      <span>جمع کالاها: {formatPrice(o.subtotal)}</span>
                      {o.discountAmount > 0 && (
                        <span className="text-sport">تخفیف ({o.discountCode}): −{formatPrice(o.discountAmount)}</span>
                      )}
                      <span>ارسال ({SHIPPING_LABELS[o.shippingMethod] || o.shippingMethod}): {formatPrice(o.shippingCost)}</span>
                      <span className="text-nova font-bold">نهایی: {formatPrice(o.total)}</span>
                    </div>

                    <div className="font-mono-tech text-[11px] text-muted-foreground flex flex-wrap gap-x-4 gap-y-1">
                      {o.approvedAt && <span>تأیید موجودی: {new Date(o.approvedAt).toLocaleString('fa-IR')}</span>}
                      {o.rejectedAt && <span>زمان رد: {new Date(o.rejectedAt).toLocaleString('fa-IR')}</span>}
                      {o.paymentRef && <span>مرجع پرداخت: <span className="text-green-400">{o.paymentRef}</span></span>}
                      {o.paidAt && <span>تاریخ پرداخت: {new Date(o.paidAt).toLocaleString('fa-IR')}</span>}
                      {o.carrier && <span>شرکت حمل: {o.carrier}</span>}
                      {o.trackingCode && (
                        <span className="inline-flex items-center gap-1.5">
                          کد رهگیری: <span className="text-nova" dir="ltr">{o.trackingCode}</span>
                          {trackingUrl && (
                            <a
                              href={trackingUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="text-nova hover:underline inline-flex items-center gap-0.5"
                            >
                              <ExternalLink size={11} />
                            </a>
                          )}
                        </span>
                      )}
                      {o.handedToCarrierAt && <span>تحویل به حمل: {new Date(o.handedToCarrierAt).toLocaleString('fa-IR')}</span>}
                      {['awaiting_payment', 'payment_rejected'].includes(canonicalStatus) && o.paymentStatus !== 'paid' && o.reservationExpiresAt && (
                        <span>مهلت رزرو: {new Date(o.reservationExpiresAt).toLocaleString('fa-IR')}</span>
                      )}
                    </div>
                  </div>

                  {/* Action controls */}
                  <div className="flex flex-col items-stretch sm:items-end gap-2 w-full sm:w-auto shrink-0">
                    {isAwaitingApproval && (
                      <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleApproveRequest(o)}
                          className="h-10 px-3.5 bg-green-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 hover:bg-green-500 disabled:opacity-40"
                        >
                          {isBusy ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                          تأیید موجودی و سفارش
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setRejectReqId(rejectReqId === o.id ? null : o.id);
                            setRejectReqReason('عدم موجودی سایز درخواستی');
                          }}
                          className="h-10 px-3.5 border border-sport text-sport text-xs font-bold flex items-center justify-center gap-1.5 hover:bg-sport/10 disabled:opacity-40"
                        >
                          <Ban size={14} /> رد درخواست (عدم موجودی)
                        </button>
                      </div>
                    )}

                    {!isAwaitingApproval && !isClosedOrder && o.paymentStatus !== 'paid' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setPayConfirmId(payConfirmId === o.id ? null : o.id);
                          setPayDraft({
                            paymentRef: '',
                            verificationMethod: 'manual_bank_account_check',
                            bankCreditVerified: false,
                            note: '',
                          });
                        }}
                        className="h-10 px-3 bg-green-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 hover:bg-green-500 disabled:opacity-40"
                      >
                        <CreditCard size={14} /> تأیید پرداخت واقعی
                      </button>
                    )}

                    {!isClosedOrder && o.paymentStatus === 'paid' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setShipOpenId(shipOpenId === o.id ? null : o.id);
                          setShipDraft({
                            carrier: o.carrier === 'تیپاکس' || o.shippingMethod === 'tipax' ? 'tipax' : 'post',
                            trackingCode: o.trackingCode || '',
                          });
                        }}
                        className="h-10 px-3 bg-nova text-white text-xs font-bold flex items-center justify-center gap-1.5 hover:opacity-90 disabled:opacity-40"
                      >
                        <Truck size={14} /> {o.trackingCode ? 'به‌روزرسانی کد رهگیری' : 'ثبت تحویل به پست/تیپاکس'}
                      </button>
                    )}

                    {!isAwaitingApproval && !isClosedOrder && (
                      <select
                        value={SELECTABLE_STATUSES.includes(canonicalStatus) ? canonicalStatus : ''}
                        disabled={isBusy}
                        onChange={(e) => e.target.value && handleStatusChange(o, e.target.value)}
                        className="h-10 bg-card border border-border px-2 text-xs focus:border-nova outline-none disabled:opacity-40"
                      >
                        {!SELECTABLE_STATUSES.includes(canonicalStatus) && (
                          <option value="">{STATUS_LABELS[canonicalStatus] || o.status}</option>
                        )}
                        {SELECTABLE_STATUSES.map((s) => {
                          const blocked = UNPAID_BLOCKED.has(s) && o.paymentStatus !== 'paid';
                          return (
                            <option key={s} value={s} disabled={blocked}>
                              {STATUS_LABELS[s]}{blocked ? ' (نیازمند پرداخت)' : ''}
                            </option>
                          );
                        })}
                      </select>
                    )}

                    <div className="flex flex-wrap items-center justify-start sm:justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={pdfBusyId === o.id}
                        onClick={() => handleDownloadInvoice(o)}
                        className="h-9 px-2.5 border border-nova text-nova text-xs font-bold hover:bg-nova/10 flex items-center gap-1 disabled:opacity-40 whitespace-nowrap"
                        title="دانلود فاکتور رسمی خرید با جزئیات کامل سفارش (PDF)"
                      >
                        {pdfBusyId === o.id ? <Loader2 size={13} className="animate-spin" /> : <FileDown size={13} />}
                        <span>فاکتور PDF</span>
                      </button>
                      {['awaiting_payment', 'payment_rejected'].includes(canonicalStatus) &&
                        o.paymentStatus !== 'paid' &&
                        Boolean(o.telegramChatId) && (
                          <button
                            type="button"
                            disabled={resendPayBusyId === o.id}
                            onClick={() => handleResendPaymentRequest(o, tgStatuses[o.id]?.state === 'failed' || tgStatuses[o.id]?.state === 'sent')}
                            className="h-9 px-2.5 border border-amber-400/60 text-amber-300 text-xs hover:bg-amber-500/10 flex items-center gap-1 disabled:opacity-40 whitespace-nowrap"
                            title="ارسال مجدد پیام درخواست پرداخت و شماره کارت به تلگرام مشتری"
                          >
                            {resendPayBusyId === o.id ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                            ارسال مجدد پیام پرداخت
                          </button>
                        )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleResendTelegram(o)}
                        className="h-9 px-2.5 border border-nova/50 text-nova text-xs hover:bg-nova/10 flex items-center gap-1 disabled:opacity-40"
                        title="ارسال مجدد اعلان کامل سفارش به تلگرام مدیریت (بدون ایجاد سفارش تکراری)"
                      >
                        <Send size={13} /> ارسال مجدد تلگرام مدیر
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => (editId === o.id ? setEditId(null) : openEdit(o))}
                        className="h-9 px-3 border border-border text-xs hover:border-nova flex items-center gap-1"
                      >
                        <Save size={14} /> ارسال / یادداشت
                      </button>
                      <button
                        type="button"
                        onClick={() => setHistoryOpenId(historyOpenId === o.id ? null : o.id)}
                        className="h-9 px-2.5 border border-border text-xs hover:border-nova flex items-center gap-1"
                        title="تاریخچه وضعیت"
                      >
                        <History size={14} />
                      </button>
                      {(isAwaitingApproval || diagResults[o.id] || diagLastFailures[o.id]) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (diagOpenId === o.id) {
                              setDiagOpenId(null);
                            } else {
                              void loadOrderApproveDiagnostic(o.id, diagLastFailures[o.id]?.traceId || '');
                            }
                          }}
                          className="h-9 px-2.5 border border-amber-500/50 text-amber-300 text-xs hover:bg-amber-500/10 flex items-center gap-1"
                          title="بررسی فقط‌خواندنی مجوزهای تأیید سفارش (بدون تغییر داده)"
                        >
                          {diagBusyId === o.id ? <Loader2 size={13} className="animate-spin" /> : <Activity size={13} />}
                          <span className="hidden sm:inline">بررسی مجوز</span>
                        </button>
                      )}
                      {!isClosedOrder && !isAwaitingApproval && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setCancelConfirmId(cancelConfirmId === o.id ? null : o.id);
                            setCancelReason('');
                          }}
                          className="h-9 px-2.5 border border-border hover:border-sport text-sport flex items-center gap-1 text-xs"
                          title="لغو سفارش و آزادسازی موجودی"
                        >
                          <Ban size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Inline Reject Order Request (no window.prompt!) */}
                {rejectReqId === o.id && (
                  <div className="border border-sport/50 bg-sport/10 p-3 space-y-2">
                    <div className="text-xs font-bold text-sport">
                      رد درخواست سفارش {o.orderCode} (این پیام به تلگرام مشتری ارسال می‌شود و شماره کارت ارسال نخواهد شد):
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <input
                        value={rejectReqReason}
                        onChange={(e) => setRejectReqReason(e.target.value)}
                        placeholder="دلیل رد درخواست (مثلاً: عدم موجودی سایز انتخابی)"
                        className="flex-1 min-w-[220px] h-9 bg-background border border-border px-2.5 text-xs focus:border-sport outline-none"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleRejectRequest(o)}
                        className="h-9 px-4 bg-sport text-white text-xs font-bold"
                      >
                        {isBusy ? 'در حال ثبت...' : 'تأیید رد درخواست'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setRejectReqId(null)}
                        className="h-9 px-3 border border-border text-xs"
                      >
                        انصراف
                      </button>
                    </div>
                  </div>
                )}

                {/* Inline Confirm Real Payment */}
                {payConfirmId === o.id && (
                  <div className="border border-green-500/40 bg-green-500/5 p-3 space-y-2">
                    <div className="text-xs font-bold text-green-400">
                      تأیید پرداخت واقعی سفارش {o.orderCode} ({formatPrice(o.total)})
                    </div>
                    <div className="grid sm:grid-cols-3 gap-2">
                      <input
                        value={payDraft.paymentRef}
                        onChange={(e) => setPayDraft({ ...payDraft, paymentRef: e.target.value })}
                        placeholder="شماره پیگیری بانکی (الزامی، حداقل ۴ کاراکتر)"
                        className="h-10 bg-background border border-border px-2.5 text-xs focus:border-nova outline-none"
                        dir="ltr"
                      />
                      <select
                        value={payDraft.verificationMethod}
                        onChange={(e) => setPayDraft({ ...payDraft, verificationMethod: e.target.value })}
                        className="h-10 bg-background border border-border px-2 text-xs focus:border-nova outline-none"
                      >
                        <option value="manual_bank_account_check">بررسی دستی حساب بانکی</option>
                        <option value="bank_statement_reconciliation">تطبیق صورت‌حساب بانکی</option>
                      </select>
                      <input
                        value={payDraft.note}
                        onChange={(e) => setPayDraft({ ...payDraft, note: e.target.value })}
                        placeholder="یادداشت داخلی مدیریت (اختیاری)"
                        className="h-10 bg-background border border-border px-2.5 text-xs focus:border-nova outline-none"
                      />
                    </div>
                    <label className="flex items-start gap-2 text-[11px] text-amber-200 border border-amber-400/30 bg-amber-500/5 p-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={payDraft.bankCreditVerified === true}
                        onChange={(e) => setPayDraft({ ...payDraft, bankCreditVerified: e.target.checked })}
                        className="mt-0.5 accent-green-500"
                      />
                      <span>
                        تأیید می‌کنم که واریز واقعی مبلغ <strong className="text-nova">{formatPrice(o.total)}</strong> را شخصاً در حساب بانکی فروشگاه مشاهده و راستی‌آزمایی کرده‌ام (تصویر رسید یا OCR به‌تنهایی اثبات واریز نیست).
                      </span>
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={isBusy || !payDraft.bankCreditVerified}
                        onClick={() => handleConfirmPayment(o)}
                        className="flex-1 min-w-[160px] h-10 bg-green-600 text-white text-xs font-bold disabled:opacity-40"
                      >
                        {isBusy ? 'در حال ثبت...' : 'تأیید نهایی پرداخت'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPayConfirmId(null)}
                        className="h-10 px-3 border border-border text-xs"
                      >
                        انصراف
                      </button>
                    </div>
                  </div>
                )}

                {/* Inline Real Carrier Handoff & Tracking Dispatch */}
                {shipOpenId === o.id && (
                  <div className="border border-nova/40 bg-nova/5 p-3 space-y-2">
                    <div className="text-xs font-bold text-nova">
                      ثبت تحویل واقعی سفارش {o.orderCode} به شرکت حمل و ارسال کد رهگیری در تلگرام
                    </div>
                    <div className="grid sm:grid-cols-3 gap-2">
                      <select
                        value={shipDraft.carrier}
                        onChange={(e) => setShipDraft({ ...shipDraft, carrier: e.target.value })}
                        className="h-10 bg-background border border-border px-2.5 text-xs focus:border-nova outline-none"
                      >
                        <option value="post">پست جمهوری اسلامی ایران (tracking.post.ir)</option>
                        <option value="tipax">تیپاکس (tipaxco.com/tracking)</option>
                      </select>
                      <input
                        value={shipDraft.trackingCode}
                        onChange={(e) => setShipDraft({ ...shipDraft, trackingCode: e.target.value })}
                        placeholder="کد رهگیری مرسوله *"
                        dir="ltr"
                        className="h-10 bg-background border border-border px-2.5 text-xs font-mono-tech focus:border-nova outline-none"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleShipOrder(o)}
                          className="flex-1 h-10 bg-nova text-white text-xs font-bold"
                        >
                          {isBusy ? 'در حال ثبت...' : 'ثبت ارسال و اطلاع به مشتری'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShipOpenId(null)}
                          className="h-10 px-3 border border-border text-xs"
                        >
                          انصراف
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Inline Cancel & Release Stock */}
                {cancelConfirmId === o.id && (
                  <div className="border border-sport/40 bg-sport/5 p-3 space-y-2">
                    <div className="text-xs text-ghost">
                      آیا سفارش <span className="font-mono-tech text-nova">{o.orderCode}</span> لغو و موجودی رزروشده آن به انبار بازگردانده شود؟
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <input
                        value={cancelReason}
                        onChange={(e) => setCancelReason(e.target.value)}
                        placeholder="دلیل لغو (اختیاری)"
                        className="flex-1 min-w-[200px] h-9 bg-background border border-border px-2.5 text-xs focus:border-nova outline-none"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleCancelOrder(o)}
                        className="h-9 px-4 bg-sport text-white text-xs font-bold"
                      >
                        {isBusy ? 'در حال لغو...' : 'تأیید لغو و بازگشت موجودی'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setCancelConfirmId(null)}
                        className="h-9 px-3 border border-border text-xs"
                      >
                        انصراف
                      </button>
                    </div>
                  </div>
                )}

                {/* Inline Shipping & Notes Editor */}
                {editId === o.id && (
                  <div className="border-t border-border pt-3 grid sm:grid-cols-2 lg:grid-cols-5 gap-2 items-end">
                    <TomanInput
                      label="هزینه ارسال (تومان)"
                      fieldLabel="هزینه ارسال"
                      value={draft.shipping_cost}
                      onChange={(val) => setDraft({ ...draft, shipping_cost: val })}
                      placeholder="مثلاً 65,000"
                      allowEmpty
                      allowZero
                      showPreview
                      inputClassName="w-full mt-1 h-10 bg-card border border-border px-2 text-sm font-mono-tech text-ghost focus:border-nova outline-none"
                    />
                    <div>
                      <label className="font-mono-tech text-[10px] text-muted-foreground">شرکت حمل</label>
                      <input
                        value={draft.carrier}
                        onChange={(e) => setDraft({ ...draft, carrier: e.target.value })}
                        placeholder="پست / تیپاکس"
                        className="w-full mt-1 h-10 bg-card border border-border px-2 text-sm focus:border-nova outline-none"
                      />
                    </div>
                    <div>
                      <label className="font-mono-tech text-[10px] text-muted-foreground">کد رهگیری</label>
                      <input
                        value={draft.tracking_code}
                        onChange={(e) => setDraft({ ...draft, tracking_code: e.target.value })}
                        dir="ltr"
                        className="w-full mt-1 h-10 bg-card border border-border px-2 text-sm focus:border-nova outline-none"
                      />
                    </div>
                    <div>
                      <label className="font-mono-tech text-[10px] text-muted-foreground">یادداشت مدیر</label>
                      <input
                        value={draft.notes}
                        onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                        className="w-full mt-1 h-10 bg-card border border-border px-2 text-sm focus:border-nova outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => saveShipping(o)}
                      className="h-10 bg-nova text-white text-sm font-bold flex items-center justify-center gap-2"
                    >
                      <Save size={15} /> ذخیره
                    </button>
                  </div>
                )}

                {/* Status History */}
                {historyOpenId === o.id && (
                  <div className="border-t border-border pt-3 space-y-1.5">
                    <div className="font-mono-tech text-[10px] text-muted-foreground">تاریخچه تغییرات سفارش</div>
                    {Array.isArray(o.statusHistory) && o.statusHistory.length > 0 ? (
                      o.statusHistory.map((h, i) => (
                        <div key={i} className="text-[11px] text-muted-foreground flex flex-wrap justify-between gap-2 border-b border-border/40 pb-1 last:border-0">
                          <span>{h.note || `${h.type}: ${h.from} → ${h.to}`}</span>
                          <span className="font-mono-tech">
                            {h.by} · {h.at ? new Date(h.at).toLocaleString('fa-IR') : ''}
                          </span>
                        </div>
                      ))
                    ) : (
                      <p className="text-xs text-muted-foreground">سابقه‌ای ثبت نشده است.</p>
                    )}
                  </div>
                )}

                {/* Read-only zero-PII Approve Diagnostic */}
                {diagOpenId === o.id && (
                  <ApproveDiagnosticPanel
                    orderCode={o.orderCode}
                    loading={diagBusyId === o.id}
                    error={diagErrors[o.id] || ''}
                    report={diagResults[o.id] || null}
                    lastFailure={diagLastFailures[o.id] || null}
                    onRefresh={() => loadOrderApproveDiagnostic(o.id, diagLastFailures[o.id]?.traceId || '')}
                    onClose={() => setDiagOpenId(null)}
                  />
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/* ---------------- TELEGRAM (SERVER-SIDE EXISTING NOVA SPORT BOT) ---------------- */
function TelegramManager() {
  const [busy, setBusy] = useState(false);
  const [testOrderBusy, setTestOrderBusy] = useState(false);
  const [status, setStatus] = useState(null);
  const [configState, setConfigState] = useState(null);
  const [webhookInfo, setWebhookInfo] = useState(null);
  const [webhookLoading, setWebhookLoading] = useState(true);
  const [webhookBusy, setWebhookBusy] = useState(false);
  const [webhookMsg, setWebhookMsg] = useState(null);
  const [foreignWebhookUrl, setForeignWebhookUrl] = useState('');
  const [slaBusy, setSlaBusy] = useState(false);
  const [slaMsg, setSlaMsg] = useState(null);
  const [e2eBusy, setE2eBusy] = useState(false);
  const [e2eSteps, setE2eSteps] = useState([]);
  const [e2eSummary, setE2eSummary] = useState(null);

  const loadWebhookStatus = useCallback(async () => {
    setWebhookLoading(true);
    try {
      const info = await telegramService.getWebhookInfo();
      setWebhookInfo(info);
      setForeignWebhookUrl(info?.hasForeignWebhook ? info.webhook?.url || '' : '');
    } catch {
      setWebhookInfo(null);
    } finally {
      setWebhookLoading(false);
    }
  }, []);

  useEffect(() => {
    telegramService
      .getTelegramStatus()
      .then((res) => setConfigState(res))
      .catch(() => setConfigState({ configured: false, hasToken: false, hasChatId: false }));
    loadWebhookStatus();
  }, [loadWebhookStatus]);

  const registerWebhook = async (force = false) => {
    setWebhookBusy(true);
    setWebhookMsg(null);
    try {
      const res = await telegramService.registerWebhook({ force });
      if (res?.ok) {
        setForeignWebhookUrl('');
        setWebhookMsg({
          ok: true,
          msg: `Webhook ربات @${res.botUsername || 'NOVA_SPORT'} با موفقیت روی سرور فعلی ثبت شد.`,
        });
        await loadWebhookStatus();
      } else if (res?.error === 'webhook_already_exists') {
        setForeignWebhookUrl(res.existingUrl || '');
        setWebhookMsg({
          ok: false,
          msg: `ربات هم‌اکنون دارای یک Webhook فعال دیگر است (${res.existingUrl}). بدون تأیید صریح جایگزین نشد.`,
        });
      } else {
        setWebhookMsg({ ok: false, msg: res?.message || res?.error || 'ثبت Webhook ناموفق بود.' });
      }
    } catch (e) {
      setWebhookMsg({ ok: false, msg: 'خطا: ' + (e?.message || String(e)) });
    } finally {
      setWebhookBusy(false);
    }
  };

  const activatePolling = async (force = false) => {
    setWebhookBusy(true);
    setWebhookMsg(null);
    try {
      const res = await telegramService.enablePolling({ force });
      if (res?.ok) {
        setForeignWebhookUrl('');
        setWebhookMsg({
          ok: true,
          msg: res.message || 'حالت دریافت خودکار دکمه‌ها و پیام‌ها (Polling) فعال شد.',
        });
        await loadWebhookStatus();
      } else if (res?.error === 'webhook_already_exists') {
        setForeignWebhookUrl(res.existingUrl || '');
        setWebhookMsg({
          ok: false,
          msg: `یک Webhook روی آدرس دیگر ثبت شده است (${res.existingUrl}). برای جایگزینی با Polling، روی دکمه تأیید جایگزینی کلیک کنید.`,
        });
      } else {
        setWebhookMsg({ ok: false, msg: res?.message || res?.error || 'فعال‌سازی Polling ناموفق بود.' });
      }
    } catch (e) {
      setWebhookMsg({ ok: false, msg: 'خطا: ' + (e?.message || String(e)) });
    } finally {
      setWebhookBusy(false);
    }
  };

  const runSlaNow = async () => {
    setSlaBusy(true);
    setSlaMsg(null);
    try {
      const res = await telegramService.runSlaCheck();
      if (res?.ok) {
        setSlaMsg({
          ok: true,
          msg: `بررسی SLA انجام شد — سفارش‌های پرداخت‌شده منتظر ارسال: ${res.checked || 0} · هشدار ۲۰ ساعته ارسال‌شده: ${res.warnings20hSent || 0} · هشدار ۲۴ ساعته: ${res.overdue24hSent || 0}`,
        });
      } else {
        setSlaMsg({ ok: false, msg: res?.message || res?.error || 'بررسی SLA ناموفق بود.' });
      }
    } catch (e) {
      setSlaMsg({ ok: false, msg: 'خطا: ' + (e?.message || String(e)) });
    } finally {
      setSlaBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const d = await telegramService.sendTelegramTest();
      if (d.ok) {
        const msgIdPart = d.message_id ? ` · message_id: ${d.message_id}` : '';
        setStatus({
          ok: true,
          msg: `پیام آزمایشی با موفقیت به ربات فعلی NOVA SPORT ارسال شد (${d.method || 'sendMessage'}${msgIdPart}).`,
        });
      } else if (d.error === 'telegram_secrets_missing') {
        setStatus({
          ok: false,
          msg: 'توکن ربات یا Chat ID در Secrets سرور تنظیم نشده است. مقادیر TELEGRAM_BOT_TOKEN و TELEGRAM_CHAT_ID را ثبت کنید.',
        });
      } else {
        setStatus({ ok: false, msg: 'خطا: ' + (d.error || 'نامشخص') });
      }
    } catch (e) {
      setStatus({ ok: false, msg: 'خطا در فراخوانی: ' + (e.message || e) });
    }
    setBusy(false);
  };

  const testOrder = async () => {
    setTestOrderBusy(true);
    setStatus(null);
    try {
      const d = await telegramService.sendTelegramTestOrder();
      if (d.ok) {
        const msgIdPart = d.message_id ? ` · message_id: ${d.message_id}` : '';
        const codePart = d.orderCode ? ` · کد: ${d.orderCode}` : '';
        setStatus({
          ok: true,
          msg: `تست سفارش آزمایشی با موفقیت به تلگرام ارسال شد و هیچ سفارشی در دیتابیس ثبت نشد (${d.method || 'sendMessage'}${codePart}${msgIdPart}).`,
        });
      } else if (d.error === 'telegram_secrets_missing') {
        setStatus({
          ok: false,
          msg: 'توکن ربات یا Chat ID در Secrets سرور تنظیم نشده است. مقادیر TELEGRAM_BOT_TOKEN و TELEGRAM_CHAT_ID را ثبت کنید.',
        });
      } else {
        setStatus({ ok: false, msg: 'خطا: ' + (d.error || 'نامشخص') });
      }
    } catch (e) {
      setStatus({ ok: false, msg: 'خطا در فراخوانی: ' + (e.message || e) });
    }
    setTestOrderBusy(false);
  };

  const runE2E = async () => {
    if (e2eBusy) return;
    setE2eBusy(true);
    setE2eSteps([]);
    setE2eSummary(null);
    try {
      const result = await runAdminE2EVerification((liveSteps) => setE2eSteps(liveSteps));
      setE2eSummary(result.ok);
    } catch (e) {
      setE2eSteps((prev) => [
        ...prev,
        { id: 'err', title: 'خطا در اجرای آزمون', ok: false, detail: e?.message || String(e) },
      ]);
      setE2eSummary(false);
    }
    setE2eBusy(false);
  };

  return (
    <div className="max-w-3xl space-y-5">
      <div className="border border-border p-6 space-y-5">
        <div>
          <h2 className="font-fa-display text-xl mb-2">اتصال ربات تلگرام NOVA SPORT</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            همه تعاملات ربات (اعلان سفارش، دکمه‌های تأیید و رد، ارسال اطلاعات کارت، دریافت رسید مشتری و ارسال کد رهگیری) منحصراً از طریق ربات فعلی NOVA SPORT و سمت سرور انجام می‌شود.
          </p>
        </div>

        {configState && (
          <div className="grid sm:grid-cols-2 gap-3 text-xs font-mono-tech">
            <div className={`border px-3 py-2.5 ${configState.hasToken ? 'border-green-500/50 text-green-400' : 'border-sport/50 text-sport'}`}>
              TELEGRAM_BOT_TOKEN: {configState.hasToken ? 'تنظیم‌شده' : 'تنظیم‌نشده'}
            </div>
            <div className={`border px-3 py-2.5 ${configState.hasChatId ? 'border-green-500/50 text-green-400' : 'border-sport/50 text-sport'}`}>
              TELEGRAM_CHAT_ID: {configState.hasChatId ? 'تنظیم‌شده' : 'تنظیم‌نشده'}
            </div>
          </div>
        )}

        {/* Update receiver status (Polling vs Webhook) & safe activation */}
        <div className="border border-nova/40 bg-card/30 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-sm text-ghost flex items-center gap-2">
              <Link2 size={15} className="text-nova" /> وضعیت دریافت دکمه‌ها، پرداخت و رسید تلگرام
            </span>
            <button
              type="button"
              disabled={webhookLoading}
              onClick={loadWebhookStatus}
              className="h-8 px-2.5 border border-border text-[11px] hover:border-nova inline-flex items-center gap-1"
            >
              <RefreshCw size={12} className={webhookLoading ? 'animate-spin' : ''} /> بروزرسانی
            </button>
          </div>

          {webhookLoading ? (
            <div className="text-xs text-muted-foreground flex items-center gap-2">
              <Loader2 size={13} className="animate-spin text-nova" /> در حال استعلام از Telegram Bot API...
            </div>
          ) : webhookInfo?.ok ? (
            <div className="space-y-1.5 text-xs font-mono-tech">
              <div>
                Bot: <span className="text-nova" dir="ltr">@{webhookInfo.bot?.username || '—'}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span>حالت فعال دریافت رویدادها:</span>
                {webhookInfo.polling?.mode === 'polling' && webhookInfo.polling?.running ? (
                  <span className="text-green-400 font-bold">
                    Polling خودکار فعال (دریافت آنی دکمه‌ها و رسیدها)
                  </span>
                ) : webhookInfo.polling?.mode === 'webhook' || webhookInfo.matchesExpected ? (
                  <span className="text-green-400 font-bold">Webhook فعال</span>
                ) : webhookInfo.polling?.mode === 'foreign_webhook_conflict' ? (
                  <span className="text-amber-300 font-bold">متوقف به‌دلیل Webhook خارجی فعال</span>
                ) : (
                  <span className="text-amber-300">غیرفعال / در حال بررسی</span>
                )}
              </div>
              {webhookInfo.polling?.mode === 'polling' && (
                <div className="text-muted-foreground">
                  رویدادهای پردازش‌شده: {webhookInfo.polling?.processedCount ?? 0}
                  {webhookInfo.polling?.lastError ? ` · آخرین خطا: ${webhookInfo.polling.lastError}` : ''}
                </div>
              )}
              <div className="break-all" dir="ltr">
                Webhook URL:{' '}
                <span className={webhookInfo.matchesExpected ? 'text-green-400' : 'text-muted-foreground'}>
                  {webhookInfo.webhook?.url || '(none — Polling active)'}
                </span>
              </div>
              {!webhookInfo.isAiStudioProxy && (
                <div className="break-all text-muted-foreground" dir="ltr">
                  Expected URL: {webhookInfo.expectedUrl}
                </div>
              )}
              <div className="text-muted-foreground">
                Pending Updates: {webhookInfo.webhook?.pendingUpdateCount ?? 0}
                {webhookInfo.webhook?.lastErrorMessage ? ` · Last Error: ${webhookInfo.webhook.lastErrorMessage}` : ''}
              </div>
              {webhookInfo.polling?.mode === 'foreign_webhook_conflict' && webhookInfo.polling?.foreignWebhookUrl && (
                <div className="border border-amber-500/40 bg-amber-500/10 text-amber-200 p-2 font-sans text-xs">
                  هشدار: این ربات هم‌اکنون به یک Webhook دیگر متصل است ({webhookInfo.polling.foreignWebhookUrl})؛ به همین دلیل تا زمانی که Webhook قبلی فعال است، دریافت خودکار دکمه‌ها روی این سرور غیرفعال مانده است. برای کارکرد فوری دکمه‌ها روی دکمه «فعال‌سازی Polling خودکار» کلیک کنید.
                </div>
              )}
              {webhookInfo.hasForeignWebhook && webhookInfo.polling?.mode !== 'foreign_webhook_conflict' && (
                <div className="border border-amber-500/40 bg-amber-500/10 text-amber-200 p-2 font-sans text-xs">
                  هشدار: این ربات هم‌اکنون به یک Webhook دیگر متصل است. قبل از جایگزینی مطمئن شوید سرویس قبلی نیاز به آن ندارد.
                </div>
              )}
            </div>
          ) : (
            <div className="text-xs text-sport">
              امکان دریافت وضعیت ربات وجود نداشت: {webhookInfo?.error || 'خطای ارتباط با تلگرام'}
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            {(!webhookInfo?.polling?.running || webhookInfo?.polling?.mode === 'foreign_webhook_conflict') && (
              <button
                type="button"
                disabled={webhookBusy}
                onClick={() => activatePolling(false)}
                className="h-10 px-4 bg-nova text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {webhookBusy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                فعال‌سازی Polling خودکار (دکمه‌ها و پیام‌ها)
              </button>
            )}
            {!webhookInfo?.isAiStudioProxy && (
              <button
                type="button"
                disabled={webhookBusy}
                onClick={() => registerWebhook(false)}
                className="h-10 px-4 border border-nova text-nova text-xs font-bold inline-flex items-center gap-1.5 hover:bg-nova/10 disabled:opacity-50"
              >
                {webhookBusy ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />}
                ثبت Webhook روی دامنه عمومی
              </button>
            )}
            {foreignWebhookUrl && (
              <button
                type="button"
                disabled={webhookBusy}
                onClick={() =>
                  webhookInfo?.isAiStudioProxy ? activatePolling(true) : registerWebhook(true)
                }
                className="h-10 px-4 border border-amber-400 text-amber-300 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-amber-500/10 disabled:opacity-50"
              >
                <AlertTriangle size={14} />{' '}
                {webhookInfo?.isAiStudioProxy
                  ? 'حذف Webhook قبلی و فعال‌سازی Polling'
                  : 'تأیید صریح و جایگزینی Webhook قبلی'}
              </button>
            )}
            <button
              type="button"
              disabled={slaBusy}
              onClick={runSlaNow}
              className="h-10 px-4 border border-border text-xs font-bold hover:border-nova inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {slaBusy ? <Loader2 size={14} className="animate-spin" /> : <Clock size={14} />}
              بررسی فوری هشدارهای SLA ۲۰/۲۴ ساعته
            </button>
          </div>

          {webhookMsg && (
            <div className={`flex items-start gap-2 text-xs ${webhookMsg.ok ? 'text-green-400' : 'text-sport'}`}>
              {webhookMsg.ok ? <CheckCircle2 size={15} className="shrink-0 mt-0.5" /> : <AlertTriangle size={15} className="shrink-0 mt-0.5" />}
              <span>{webhookMsg.msg}</span>
            </div>
          )}
          {slaMsg && (
            <div className={`flex items-start gap-2 text-xs ${slaMsg.ok ? 'text-green-400' : 'text-sport'}`}>
              {slaMsg.ok ? <CheckCircle2 size={15} className="shrink-0 mt-0.5" /> : <AlertTriangle size={15} className="shrink-0 mt-0.5" />}
              <span>{slaMsg.msg}</span>
            </div>
          )}
        </div>

        <div className="border border-border bg-card/30 p-4 space-y-1.5 text-xs text-muted-foreground">
          <div className="text-ghost font-bold mb-1">چرخه کامل اتوماسیون تلگرام NOVA SPORT:</div>
          <div>۱. ثبت درخواست سفارش توسط مشتری ← ارسال فوری اعلان و دکمه «✅ تأیید موجودی / ❌ رد درخواست» برای مدیر</div>
          <div>۲. تأیید موجودی توسط مدیر (از تلگرام یا پنل) ← کسر موجودی، رزرو کالا و ارسال خودکار شماره کارت برای مشتری</div>
          <div>۳. ارسال عکس رسید توسط مشتری ← ذخیره خصوصی در Cloudinary و ارسال به مدیر در تب «پرداخت‌ها و رسیدها»</div>
          <div>۴. تأیید/رد رسید ← اطلاع فوری به مشتری و آغاز مهلت ارسال ۲۴ ساعته (با هشدار ۲۰ و ۲۴ ساعته به مدیر)</div>
          <div>۵. تحویل واقعی به پست/تیپاکس ← ارسال کد رهگیری و لینک رسمی رهگیری به تلگرام مشتری</div>
        </div>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={test}
            disabled={busy || testOrderBusy || e2eBusy}
            className="h-12 px-5 bg-nova text-white font-bold flex items-center gap-2 clip-speed hover:scale-105 transition-transform disabled:opacity-50"
          >
            {busy ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />} ارسال پیام آزمایشی به تلگرام
          </button>

          <button
            type="button"
            onClick={testOrder}
            disabled={busy || testOrderBusy || e2eBusy}
            className="h-12 px-5 border border-nova text-nova font-bold flex items-center gap-2 hover:bg-nova/10 transition-colors disabled:opacity-50"
          >
            {testOrderBusy ? <Loader2 size={18} className="animate-spin" /> : <ShoppingBag size={18} />} ارسال تست سفارش به تلگرام
          </button>

          <button
            type="button"
            onClick={runE2E}
            disabled={busy || testOrderBusy || e2eBusy}
            className="h-12 px-5 border border-sport text-sport font-bold flex items-center gap-2 hover:bg-sport/10 transition-colors disabled:opacity-50"
          >
            {e2eBusy ? <Loader2 size={18} className="animate-spin" /> : <CheckCircle2 size={18} />} اجرای تست کامل End-to-End (سفارش، موجودی و تلگرام)
          </button>
        </div>

        {status && (
          <div className={`flex items-start gap-2 text-sm ${status.ok ? 'text-green-400' : 'text-sport'}`}>
            {status.ok ? <CheckCircle2 size={18} className="shrink-0 mt-0.5" /> : <AlertTriangle size={18} className="shrink-0 mt-0.5" />}
            <span>{status.msg}</span>
          </div>
        )}

        {e2eSteps.length > 0 && (
          <div className="border border-border bg-card/30 p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-border pb-2">
              <span className="font-bold text-sm text-ghost">گزارش واقعی آزمون End-to-End</span>
              {e2eSummary !== null && (
                <span className={`text-xs font-bold ${e2eSummary ? 'text-green-400' : 'text-sport'}`}>
                  {e2eSummary ? 'تمام مراحل با موفقیت تأیید شد' : 'برخی مراحل خطا داشت'}
                </span>
              )}
            </div>
            <div className="space-y-2">
              {e2eSteps.map((s) => (
                <div key={s.id} className="flex items-start gap-2 text-xs">
                  {s.ok ? (
                    <CheckCircle2 size={15} className="text-green-400 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle size={15} className="text-sport shrink-0 mt-0.5" />
                  )}
                  <div className="space-y-0.5">
                    <div className="text-ghost font-medium">{s.title}</div>
                    <div className="text-muted-foreground font-mono-tech text-[11px] leading-relaxed">{s.detail}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------- PRODUCT FORM (FIRESTORE + CLOUDINARY + SIZE×COLOR VARIANTS) ---------------- */
function ProductForm({ product, categories = [], onCategoryCreated, onClose, onSaved }) {
  const [catOptions, setCatOptions] = useState(categories);
  const [showQuickCat, setShowQuickCat] = useState(false);
  const [quickCatName, setQuickCatName] = useState('');
  const [creatingQuickCat, setCreatingQuickCat] = useState(false);
  const [quickCatErr, setQuickCatErr] = useState('');

  useEffect(() => {
    setCatOptions(categories);
  }, [categories]);

  const initialMatchedCat = findCategoryForProduct(product, categories);
  const initialCategoryValue =
    initialMatchedCat?.slug || product?.categoryId || product?.category || '';

  const initialImages = Array.isArray(product?.imageAssets) && product.imageAssets.length > 0
    ? product.imageAssets.map((a, idx) => ({
        url: a.url,
        publicId: a.publicId || '',
        isPrimary: idx === 0,
      }))
    : (Array.isArray(product?.images) ? product.images : []).map((url, idx) => ({
        url,
        publicId: '',
        isPrimary: idx === 0,
      }));

  const initialSizesStr = product ? (product.sizes || []).join(' ') : 'S M L XL';
  const initialColorsStr = product?.colors?.join('، ') || '';
  const initialSizesArr = parseListInput(initialSizesStr, /[\s,،]+/);
  const initialColorsArr = parseListInput(initialColorsStr, /[,،]+/);
  const persistedPublicIds = new Set(initialImages.map((a) => a.publicId).filter(Boolean));

  const [f, setF] = useState({
    name: product?.name || '',
    code: product?.code || '',
    short_description: product?.shortDescription ?? product?.short_description ?? '',
    description: product?.description || '',
    price: product?.price ?? '',
    sale_price: product?.salePrice ?? product?.sale_price ?? '',
    sizes: initialSizesStr,
    colors: initialColorsStr,
    stock: product?.stock ?? 0,
    category: initialCategoryValue,
    fabric: product?.fabric || '',
    features: product?.features?.join('\n') || '',
    size_chart: product?.sizeChart ?? product?.size_chart ?? null,
    active: product?.active !== false,
    is_new: Boolean(product?.isNew ?? product?.is_new),
    is_bestseller: Boolean(product?.isBestseller ?? product?.is_bestseller),
  });

  const handleQuickCreateCategory = async () => {
    const trimmed = quickCatName.trim();
    if (!trimmed || creatingQuickCat) return;
    setCreatingQuickCat(true);
    setQuickCatErr('');
    try {
      const created = await categoriesService.createCategory({
        name: trimmed,
        slug: slugifyCategory(trimmed),
        active: true,
        sortOrder: catOptions.length * 10 + 10,
      });
      setCatOptions((prev) => [...prev, created]);
      setF((prev) => ({ ...prev, category: created.slug }));
      setQuickCatName('');
      setShowQuickCat(false);
      onCategoryCreated?.();
    } catch (err) {
      setQuickCatErr(friendlyError(err));
    } finally {
      setCreatingQuickCat(false);
    }
  };

  const [imageAssets, setImageAssets] = useState(initialImages);
  const [sessionUploadedIds, setSessionUploadedIds] = useState([]);
  const [urlInput, setUrlInput] = useState('');
  const [variants, setVariants] = useState(() => {
    if (Array.isArray(product?.variants) && product.variants.length > 0) {
      return buildVariantMatrix(product.code || 'SKU', initialSizesArr, initialColorsArr, product.variants);
    }
    return buildVariantMatrix(product?.code || 'SKU', initialSizesArr, initialColorsArr, []);
  });
  const [loadingLiveVariants, setLoadingLiveVariants] = useState(Boolean(product?.id));
  const [variantsError, setVariantsError] = useState(null);

  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [uploadingPreviews, setUploadingPreviews] = useState([]);
  const [replacingIdx, setReplacingIdx] = useState(null);
  const [deletingImgIdx, setDeletingImgIdx] = useState(null);
  const [storageStatus, setStorageStatus] = useState(null);
  const [formMsg, setFormMsg] = useState(null);
  const [bulkStock, setBulkStock] = useState('');

  const drawerRef = useRef(null);
  const fileInputRef = useRef(null);
  const replaceInputRef = useRef(null);
  const replaceTargetIdxRef = useRef(null);

  const showErrorMsg = (text) => {
    setFormMsg({ ok: false, text });
    if (drawerRef.current) {
      drawerRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  // Lock body scroll while ProductForm drawer is open
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  // Revoke any temporary preview blob URLs on unmount
  useEffect(() => {
    return () => {
      uploadingPreviews.forEach((p) => {
        if (p?.previewUrl) URL.revokeObjectURL(p.previewUrl);
      });
    };
  }, [uploadingPreviews]);

  // Load live subcollection variant inventory when editing so we never overwrite real post-order stock
  useEffect(() => {
    let active = true;
    storageService
      .getStorageStatus()
      .then((s) => {
        if (active) setStorageStatus(s || null);
      })
      .catch(() => {
        if (active) {
          setStorageStatus({
            configured: false,
            cloudNameFormatValid: false,
            issueMessageFa: 'خطا در بررسی وضعیت سرویس تصاویر Cloudinary.',
          });
        }
      });

    if (product?.id) {
      setLoadingLiveVariants(true);
      setVariantsError(null);
      productsService
        .getProductLiveVariants(product.id, { includeInactive: true, throwOnError: true })
        .then((live) => {
          if (!active) return;
          if (!Array.isArray(live) || live.length === 0) {
            if (Array.isArray(product.variants) && product.variants.length > 0) {
              setVariantsError({
                status: 404,
                text: 'زیرکالکشن تنوع‌های زنده در دیتابیس یافت نشد (404)؛ مقادیر خلاصه روی سند محصول نمایش داده شده‌اند.',
              });
            }
            return;
          }
          if (
            initialSizesArr.length === 0 &&
            initialColorsArr.length === 0 &&
            live.length === 1 &&
            String(live[0].variantId || '').toUpperCase() === 'DEFAULT'
          ) {
            setF((prev) => ({ ...prev, stock: Number(live[0].stock || 0) }));
          } else {
            setVariants(buildVariantMatrix(product.code || 'SKU', initialSizesArr, initialColorsArr, live));
          }
        })
        .catch((err) => {
          if (!active) return;
          setVariantsError({
            status: Number(err?.status) || 502,
            text:
              err?.message ||
              'خواندن تنوع‌های واقعی محصول از دیتابیس ناموفق بود؛ مقادیر ذخیره‌شده قبلی نمایش داده شده‌اند.',
          });
        })
        .finally(() => {
          if (active) setLoadingLiveVariants(false);
        });
    }

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product?.id]);

  const parsedSizes = parseListInput(f.sizes, /[\s,،]+/);
  const parsedColors = parseListInput(f.colors, /[,،]+/);

  // همگام‌سازی ماتریس تنوع‌ها هنگام تغییر سایزها یا رنگ‌ها بدون پاک کردن موجودی‌های واردشده
  const syncMatrix = (nextCode, nextSizesStr, nextColorsStr) => {
    const sList = parseListInput(nextSizesStr, /[\s,،]+/);
    const cList = parseListInput(nextColorsStr, /[,،]+/);
    setVariants((prev) => buildVariantMatrix(nextCode || 'SKU', sList, cList, prev));
  };

  const handleClose = () => {
    // Clean up unsaved newly uploaded images without touching already-persisted product images
    sessionUploadedIds.forEach((pid) => {
      if (pid && !persistedPublicIds.has(pid)) {
        storageService.deleteImage(pid).catch(() => {});
      }
    });
    onClose();
  };

  const handleUploadFiles = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length || uploading || replacingIdx !== null) return;

    const remainingSlots = Math.max(0, 12 - imageAssets.length);
    if (remainingSlots === 0) {
      showErrorMsg('حداکثر ۱۲ تصویر برای هر محصول قابل ثبت است.');
      return;
    }
    const batchFiles = files.slice(0, remainingSlots);
    const localPreviews = batchFiles.map((file, i) => ({
      id: `${Date.now()}-${i}`,
      name: file.name,
      previewUrl: URL.createObjectURL(file),
    }));

    setUploading(true);
    setUploadingPreviews(localPreviews);
    setUploadProgress({ percent: 5, completed: 0, total: batchFiles.length, currentFile: batchFiles[0]?.name || '' });
    setFormMsg(null);

    try {
      const { uploaded, failed } = await storageService.uploadImages(batchFiles, {
        scope: 'products',
        onProgress: (p) => setUploadProgress(p),
      });
      if (uploaded.length > 0) {
        const newIds = uploaded.map((u) => u.publicId).filter(Boolean);
        if (newIds.length > 0) {
          setSessionUploadedIds((prev) => [...new Set([...prev, ...newIds])]);
        }
        setImageAssets((prev) => {
          const merged = [
            ...prev,
            ...uploaded.map((u) => ({ url: u.url, publicId: u.publicId || '', isPrimary: false })),
          ].slice(0, 12);
          return merged.map((a, idx) => ({ ...a, isPrimary: idx === 0 }));
        });
      }
      if (failed.length > 0) {
        const firstErr = failed[0].message;
        setFormMsg({
          ok: false,
          text:
            uploaded.length > 0
              ? `${uploaded.length} تصویر بارگذاری شد، اما ${failed.length} مورد با خطا مواجه شد: ${firstErr}`
              : `بارگذاری تصویر ناموفق بود: ${firstErr}`,
        });
      } else if (uploaded.length > 0) {
        setFormMsg({
          ok: true,
          text: `${uploaded.length} تصویر با موفقیت در Cloudinary بارگذاری شد. برای ثبت نهایی «ذخیره محصول» را بزنید.`,
        });
      }
    } finally {
      localPreviews.forEach((p) => URL.revokeObjectURL(p.previewUrl));
      setUploadingPreviews([]);
      setUploadProgress(null);
      setUploading(false);
    }
  };

  const triggerReplaceImage = (idx) => {
    if (uploading || replacingIdx !== null) return;
    replaceTargetIdxRef.current = idx;
    replaceInputRef.current?.click();
  };

  const handleReplaceFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const idx = replaceTargetIdxRef.current;
    replaceTargetIdxRef.current = null;
    if (!file || idx == null || uploading || replacingIdx !== null) return;

    const currentItem = imageAssets[idx];
    if (!currentItem) return;

    setReplacingIdx(idx);
    setUploadProgress({ percent: 5, completed: 0, total: 1, currentFile: file.name });
    setFormMsg(null);

    try {
      // آپلود تصویر جدید پیش از تغییر یا حذف تصویر قبلی (حذف تصویر قبلی ذخیره‌شده فقط پس از موفقیت ذخیره Firestore انجام می‌شود)
      const uploaded = await storageService.uploadImage(file, {
        scope: 'products',
        onPercent: (pct) => setUploadProgress({ percent: pct, completed: 0, total: 1, currentFile: file.name }),
      });

      if (uploaded.publicId) {
        setSessionUploadedIds((prev) => [...new Set([...prev, uploaded.publicId])]);
      }

      // اگر تصویر قبلی موقتی (ذخیره‌نشده در این نشست) بوده، همین حالا پاک شود
      if (currentItem.publicId && !persistedPublicIds.has(currentItem.publicId) && currentItem.publicId !== uploaded.publicId) {
        storageService.deleteImage(currentItem.publicId).catch(() => {});
        setSessionUploadedIds((prev) => prev.filter((id) => id !== currentItem.publicId));
      }

      setImageAssets((prev) =>
        prev.map((item, i) =>
          i === idx
            ? { url: uploaded.url, publicId: uploaded.publicId || '', isPrimary: idx === 0 }
            : item
        )
      );
      setFormMsg({
        ok: true,
        text: 'تصویر جدید با موفقیت جایگزین شد. برای ثبت نهایی در فروشگاه روی «ذخیره محصول» کلیک کنید.',
      });
    } catch (err) {
      setFormMsg({
        ok: false,
        text: `جایگزینی تصویر ناموفق بود: ${err instanceof Error ? err.message : 'خطای نامشخص'}`,
      });
    } finally {
      setReplacingIdx(null);
      setUploadProgress(null);
    }
  };

  const addImageByUrl = () => {
    const u = urlInput.trim();
    if (!u) return;
    if (u.startsWith('data:')) {
      setFormMsg({ ok: false, text: 'تصویر Base64 مجاز نیست. لطفاً فایل را از طریق Cloudinary بارگذاری کنید.' });
      return;
    }
    if (!/^https?:\/\//i.test(u)) {
      setFormMsg({ ok: false, text: 'آدرس تصویر باید با https:// یا http:// شروع شود.' });
      return;
    }
    if (imageAssets.some((a) => a.url === u)) {
      setUrlInput('');
      return;
    }
    setImageAssets((prev) => {
      const next = [...prev, { url: u, publicId: '', isPrimary: prev.length === 0 }].slice(0, 12);
      return next.map((a, idx) => ({ ...a, isPrimary: idx === 0 }));
    });
    setUrlInput('');
    setFormMsg(null);
  };

  const setPrimaryImage = (idx) => {
    setImageAssets((prev) => {
      const picked = prev[idx];
      if (!picked) return prev;
      const rest = prev.filter((_, i) => i !== idx);
      return [
        { ...picked, isPrimary: true },
        ...rest.map((a) => ({ ...a, isPrimary: false })),
      ];
    });
  };

  const removeImage = async (idx) => {
    const target = imageAssets[idx];
    if (!target) return;
    setDeletingImgIdx(idx);
    setFormMsg(null);
    // Delete immediately ONLY if uploaded during this unsaved session; defer persisted deletions until save succeeds!
    if (target.publicId && !persistedPublicIds.has(target.publicId)) {
      try {
        await storageService.deleteImage(target.publicId);
        setSessionUploadedIds((prev) => prev.filter((id) => id !== target.publicId));
      } catch (err) {
        setFormMsg({
          ok: false,
          text: `تصویر از لیست حذف شد اما حذف فایل موقت در Cloudinary خطا داد: ${err.message || err}`,
        });
      }
    }
    setImageAssets((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      return next.map((a, i) => ({ ...a, isPrimary: i === 0 }));
    });
    setDeletingImgIdx(null);
  };

  const updateVariant = (idx, patch) => {
    setVariants((prev) => prev.map((v, i) => (i === idx ? { ...v, ...patch } : v)));
  };

  const regenerateVariantSkus = () => {
    const baseCode = f.code.trim().toUpperCase() || 'SKU';
    setVariants((prev) =>
      prev.map((v) => ({
        ...v,
        sku: generateVariantSku(baseCode, v.size, v.color),
      }))
    );
  };

  const applyBulkStock = () => {
    const n = Math.max(0, Math.floor(Number(bulkStock) || 0));
    setVariants((prev) => prev.map((v) => ({ ...v, stock: n })));
    setBulkStock('');
  };

  const computedTotalStock =
    variants.length > 0
      ? variants.reduce((sum, v) => sum + (v.active !== false ? Math.max(0, Number(v.stock) || 0) : 0), 0)
      : Math.max(0, Number(f.stock) || 0);

  const hasLegacySuspiciousPrice = Boolean(product?.id && isSuspiciousLegacyPrice(product.price));

  const save = async (e) => {
    e.preventDefault();
    if (loadingLiveVariants || uploading || replacingIdx !== null || saving) return;
    setSaving(true);
    setFormMsg(null);

    const parsedPrice = parseTomanInput(f.price, { allowZero: false, fieldLabel: 'قیمت اصلی' });
    if (!parsedPrice.ok) {
      showErrorMsg(parsedPrice.error);
      setSaving(false);
      return;
    }
    const priceNum = parsedPrice.value;

    let salePriceNum = null;
    if (String(f.sale_price ?? '').trim() !== '') {
      const parsedSale = parseTomanInput(f.sale_price, { allowZero: false, fieldLabel: 'قیمت تخفیفی' });
      if (!parsedSale.ok) {
        showErrorMsg(parsedSale.error);
        setSaving(false);
        return;
      }
      salePriceNum = parsedSale.value;
    }

    if (salePriceNum != null && salePriceNum >= priceNum) {
      showErrorMsg('قیمت تخفیفی باید کمتر از قیمت اصلی محصول باشد.');
      setSaving(false);
      return;
    }

    // اگر مدیر لینک تصویر را در کادر Paste کرده ولی فراموش کرده دکمه «افزودن لینک» را بزند، خودکار ثبت شود
    let effectiveImageAssets = [...imageAssets];
    const pendingUrl = urlInput.trim();
    if (pendingUrl) {
      if (pendingUrl.startsWith('data:')) {
        showErrorMsg('تصویر Base64 مجاز نیست. لطفاً فایل را از طریق Cloudinary بارگذاری کنید.');
        setSaving(false);
        return;
      }
      if (!/^https?:\/\//i.test(pendingUrl)) {
        showErrorMsg('لینک تصویر واردشده معتبر نیست؛ باید با https:// یا http:// شروع شود.');
        setSaving(false);
        return;
      }
      if (!effectiveImageAssets.some((a) => a.url === pendingUrl) && effectiveImageAssets.length < 12) {
        effectiveImageAssets = [
          ...effectiveImageAssets,
          { url: pendingUrl, publicId: '', isPrimary: effectiveImageAssets.length === 0 },
        ].map((a, idx) => ({ ...a, isPrimary: idx === 0 }));
      }
    }

    const payload = {
      name: f.name,
      code: f.code,
      shortDescription: f.short_description,
      description: f.description,
      price: priceNum,
      salePrice: salePriceNum,
      imageAssets: effectiveImageAssets,
      images: effectiveImageAssets.map((a) => a.url),
      sizes: parsedSizes,
      colors: parsedColors,
      variants,
      stock: computedTotalStock,
      categoryId: f.category,
      fabric: f.fabric,
      features: f.features.split('\n').map((s) => s.trim()).filter(Boolean),
      sizeChart: f.size_chart,
      active: f.active,
      isNew: f.is_new,
      isBestseller: f.is_bestseller,
      sizeStockEnabled: variants.length > 0,
    };

    try {
      if (product?.id) {
        await productsService.updateProduct(product.id, payload);
      } else {
        await productsService.createProduct(payload);
      }
      // Post-save safe cleanup: delete persisted images that were removed or replaced by admin
      const keptPublicIds = new Set(effectiveImageAssets.map((a) => a.publicId).filter(Boolean));
      for (const oldPid of persistedPublicIds) {
        if (!keptPublicIds.has(oldPid)) {
          storageService.deleteImage(oldPid).catch(() => {});
        }
      }
      onSaved();
    } catch (err) {
      showErrorMsg(friendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] bg-background/70 backdrop-blur-sm flex justify-end">
      <div
        ref={drawerRef}
        className="relative w-full sm:max-w-2xl bg-background border-l border-border h-[100dvh] overflow-y-auto"
      >
        <div className="sticky top-0 bg-background/95 backdrop-blur border-b border-border px-4 sm:px-5 h-14 flex items-center justify-between z-10">
          <span className="text-xs font-bold text-nova tracking-wide">
            {product?.id ? 'ویرایش محصول' : product?._isDuplicate ? 'کپی محصول جدید (پیش‌نویس)' : 'ثبت محصول جدید'}
          </span>
          <button
            type="button"
            onClick={handleClose}
            className="w-10 h-10 grid place-items-center text-ghost hover:text-sport"
            aria-label="بستن"
          >
            <X size={22} />
          </button>
        </div>

        <form onSubmit={save} className="p-4 sm:p-5 space-y-5 pb-10">
          {product?._isDuplicate && (
            <div className="flex items-start gap-2 text-xs p-3 border border-nova/50 bg-nova/10 text-ghost leading-relaxed">
              <Copy size={15} className="shrink-0 mt-0.5 text-nova" />
              <span>
                این فرم از روی محصول قبلی کپی شده و به‌صورت <strong>پیش‌نویس</strong> باز است. لطفاً پیش از ذخیره، نام، کد محصول (SKU) و در صورت نیاز رنگ یا تصاویر را ویرایش کنید.
              </span>
            </div>
          )}
          {hasLegacySuspiciousPrice && (
            <div className="flex items-start gap-2 text-xs p-3 border border-amber-400/60 bg-amber-500/10 text-amber-200 leading-relaxed">
              <AlertTriangle size={16} className="shrink-0 mt-0.5 text-amber-300" />
              <span>
                هشدار قیمت: قیمت ذخیره‌شده این محصول ({formatPrice(product.price)}) کمتر از 1,000 تومان است که احتمالاً ناشی از ورود جداکننده هزارگان در نسخه قبلی بوده است. لطفاً قیمت دقیق به تومان (مثلاً 2,950,000) را وارد و ذخیره کنید.
              </span>
            </div>
          )}

          {formMsg && (
            <div
              className={`flex items-start gap-2 text-xs p-3 border ${
                formMsg.ok
                  ? 'border-green-500/40 text-green-400 bg-green-500/5'
                  : 'border-sport/40 text-sport bg-sport/5'
              }`}
            >
              {formMsg.ok ? <CheckCircle2 size={15} className="shrink-0 mt-0.5" /> : <AlertTriangle size={15} className="shrink-0 mt-0.5" />}
              <span>{formMsg.text}</span>
            </div>
          )}

          {/* اطلاعات پایه */}
          <In label="نام محصول *" value={f.name} onChange={(v) => setF({ ...f, name: v })} required />

          <div className="grid sm:grid-cols-3 gap-3">
            <In
              label="کد محصول (SKU) *"
              value={f.code}
              onChange={(v) => {
                const upper = v.toUpperCase();
                setF({ ...f, code: upper });
              }}
              placeholder="NOVA-102"
              required
            />
            <div>
              <TomanInput
                label="قیمت اصلی (تومان) *"
                fieldLabel="قیمت اصلی"
                value={f.price}
                onChange={(val) => setF({ ...f, price: val })}
                placeholder="مثلاً 2,950,000"
                allowEmpty={false}
                allowZero={false}
                showPreview
              />
              {!String(f.price ?? '').trim() && (
                <div className="text-[10px] text-muted-foreground mt-1">عدد کامل به تومان (مثلاً 2,950,000)</div>
              )}
            </div>
            <TomanInput
              label="قیمت تخفیفی (اختیاری)"
              fieldLabel="قیمت تخفیفی"
              value={f.sale_price}
              onChange={(val) => setF({ ...f, sale_price: val })}
              placeholder="خالی = بدون تخفیف"
              allowEmpty
              allowZero={false}
              showPreview
            />
          </div>

          <In label="توضیح کوتاه" value={f.short_description} onChange={(v) => setF({ ...f, short_description: v })} />
          <TA label="توضیحات کامل" value={f.description} onChange={(v) => setF({ ...f, description: v })} />

          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between gap-2">
                <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">دسته‌بندی محصول</label>
                <button
                  type="button"
                  onClick={() => {
                    setShowQuickCat((v) => !v);
                    setQuickCatErr('');
                  }}
                  className="text-[11px] text-nova hover:underline inline-flex items-center gap-1"
                >
                  <MoreVertical size={12} />
                  {showQuickCat ? 'بستن' : 'دیگر / دسته جدید'}
                </button>
              </div>
              <select
                value={f.category || ''}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === '__new__') {
                    setShowQuickCat(true);
                    setQuickCatErr('');
                    return;
                  }
                  setF({ ...f, category: val });
                }}
                className="w-full mt-1.5 h-11 bg-card/40 border border-border px-3 text-sm focus:border-nova outline-none"
              >
                <option value="">— انتخاب دسته‌بندی —</option>
                {mergeWithDefaultCategories(catOptions, { includeOther: true }).map((c) => (
                  <option key={c.id || c.slug} value={c.slug || c.id}>
                    {c.isOther ? `${c.name} (...)` : c.name}{c.active === false ? ' (غیرفعال)' : ''}
                  </option>
                ))}
                {f.category &&
                  !mergeWithDefaultCategories(catOptions, { includeOther: true }).some(
                    (c) => (c.slug || c.id) === f.category
                  ) && (
                    <option value={f.category}>{f.category} (فعلی)</option>
                  )}
                <option value="__new__">+ ساخت دسته‌بندی جدید...</option>
              </select>
              {/* Quick-pick buttons for the 7 default sportswear categories + سایر (...) + ساخت جدید */}
              <div className="flex flex-wrap gap-1.5 mt-2">
                {[...DEFAULT_CATEGORY_OPTIONS, OTHER_CATEGORY_OPTION].map((defCat) => {
                  const existing = catOptions.find(
                    (c) => String(c.slug || '').toLowerCase() === defCat.slug.toLowerCase()
                  );
                  const selected =
                    String(f.category || '').toLowerCase() === defCat.slug.toLowerCase() ||
                    (existing?.id && String(f.category || '') === String(existing.id));
                  return (
                    <button
                      key={defCat.slug}
                      type="button"
                      onClick={() => setF((prev) => ({ ...prev, category: defCat.slug }))}
                      className={`h-8 px-2.5 text-[11px] border transition-colors whitespace-nowrap ${
                        selected
                          ? 'border-nova bg-nova/15 text-nova font-bold'
                          : 'border-border text-muted-foreground hover:border-nova/60 hover:text-ghost'
                      }`}
                    >
                      {defCat.isOther ? `${defCat.name} (...)` : defCat.name}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setShowQuickCat((v) => !v);
                    setQuickCatErr('');
                  }}
                  className="h-8 px-2.5 text-[11px] border border-dashed border-nova/60 text-nova hover:bg-nova/10 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <MoreVertical size={12} />
                  دسته جدید
                </button>
              </div>
              {showQuickCat && (
                <div className="mt-2 p-2.5 border border-nova/40 bg-nova/5 space-y-2">
                  <div className="flex gap-2">
                    <input
                      value={quickCatName}
                      onChange={(e) => setQuickCatName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleQuickCreateCategory();
                        }
                      }}
                      placeholder="نام دسته جدید (مثلاً: لگ ورزشی)"
                      className="flex-1 h-9 bg-background border border-border px-2.5 text-xs focus:border-nova outline-none"
                    />
                    <button
                      type="button"
                      disabled={creatingQuickCat || !quickCatName.trim()}
                      onClick={handleQuickCreateCategory}
                      className="h-9 px-3 bg-nova text-white text-xs font-bold disabled:opacity-50 inline-flex items-center gap-1"
                    >
                      {creatingQuickCat && <Loader2 size={12} className="animate-spin" />}
                      ایجاد
                    </button>
                  </div>
                  {quickCatName.trim() && (
                    <div className="text-[10px] font-mono-tech text-muted-foreground" dir="ltr">
                      slug: {slugifyCategory(quickCatName) || '—'}
                    </div>
                  )}
                </div>
              )}
              {quickCatErr && <div className="text-[11px] text-sport mt-1">{quickCatErr}</div>}
              {catOptions.length === 0 && !showQuickCat && (
                <p className="text-[11px] text-amber-300 mt-1">
                  روی یکی از دسته‌های پیش‌فرض بالا کلیک کنید تا به‌صورت خودکار ساخته و انتخاب شود.
                </p>
              )}
            </div>
            <In label="جنس پارچه" value={f.fabric} onChange={(v) => setF({ ...f, fabric: v })} />
          </div>

          {/* مدیریت چندتصویری Cloudinary */}
          <div className="border border-border p-4 space-y-3 bg-card/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono-tech text-[10px] text-nova tracking-widest">
                تصاویر محصول ({imageAssets.length}/12 — CLOUDINARY)
              </span>
              {storageStatus && storageStatus.ready === false && (
                <span className="text-[11px] text-sport font-bold">
                  {storageStatus.issueCode === 'invalid_cloud_name_format'
                    ? 'cloud_name نامعتبر در Secrets'
                    : 'پیکربندی Cloudinary ناقص'}
                </span>
              )}
            </div>

            {storageStatus && (storageStatus.ready === false || (storageStatus.provider === 'cloudinary' && storageStatus.cloudNameFormatValid === false)) && storageStatus.issueMessageFa && (
              <div className="border border-sport/60 bg-sport/10 text-sport text-xs p-3 leading-relaxed flex items-start gap-2">
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                <span>{storageStatus.issueMessageFa}</span>
              </div>
            )}

            {(imageAssets.length > 0 || uploadingPreviews.length > 0) ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {imageAssets.map((img, idx) => (
                  <div
                    key={`${img.url}-${idx}`}
                    className={`border ${idx === 0 ? 'border-nova' : 'border-border'} bg-card overflow-hidden`}
                  >
                    <div className="aspect-[3/4] relative bg-background">
                      <SmartImage src={img.url} alt="" width={320} className="w-full h-full object-cover" />
                      {idx === 0 && (
                        <span className="absolute top-1.5 right-1.5 bg-nova text-white font-mono-tech text-[9px] px-1.5 py-0.5 flex items-center gap-1">
                          <Star size={10} className="fill-white" /> اصلی
                        </span>
                      )}
                      {replacingIdx === idx && (
                        <div className="absolute inset-0 bg-background/80 grid place-items-center">
                          <div className="text-center space-y-1">
                            <Loader2 size={20} className="animate-spin text-nova mx-auto" />
                            <div className="text-[10px] font-mono-tech text-nova">
                              {uploadProgress?.percent ?? 0}%
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="p-1.5 flex items-center justify-between gap-1 bg-background/90">
                      {idx !== 0 ? (
                        <button
                          type="button"
                          onClick={() => setPrimaryImage(idx)}
                          className="text-[10px] text-nova hover:underline px-1 min-h-[28px]"
                        >
                          اصلی
                        </button>
                      ) : (
                        <span className="text-[10px] text-muted-foreground px-1">تصویر اول</span>
                      )}
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={uploading || replacingIdx !== null}
                          onClick={() => triggerReplaceImage(idx)}
                          className="text-[10px] text-ghost hover:text-nova border border-border hover:border-nova px-1.5 h-7 disabled:opacity-40"
                          title="جایگزینی این تصویر با فایل جدید"
                        >
                          جایگزینی
                        </button>
                        <button
                          type="button"
                          disabled={deletingImgIdx === idx || replacingIdx === idx}
                          onClick={() => removeImage(idx)}
                          className="text-sport hover:bg-sport/10 w-7 h-7 grid place-items-center disabled:opacity-40"
                          aria-label="حذف تصویر"
                        >
                          {deletingImgIdx === idx ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                        </button>
                      </div>
                    </div>
                  </div>
                ))}

                {uploadingPreviews.map((p) => (
                  <div key={p.id} className="border border-nova/60 bg-card overflow-hidden opacity-85">
                    <div className="aspect-[3/4] relative bg-background">
                      <img src={p.previewUrl} alt={p.name} className="w-full h-full object-cover" />
                      <div className="absolute inset-0 bg-background/65 grid place-items-center">
                        <div className="text-center space-y-1">
                          <Loader2 size={20} className="animate-spin text-nova mx-auto" />
                          <div className="text-[10px] font-mono-tech text-nova">در حال آپلود...</div>
                        </div>
                      </div>
                    </div>
                    <div className="p-1.5 text-[10px] text-muted-foreground truncate bg-background/90">
                      {p.name}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">هنوز تصویری برای این محصول ثبت نشده است.</p>
            )}

            {uploadProgress && (
              <div className="space-y-1.5 border border-nova/30 bg-nova/5 p-2.5">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-ghost truncate">
                    در حال بارگذاری {uploadProgress.currentFile ? `«${uploadProgress.currentFile}»` : '...'}
                  </span>
                  <span className="font-mono-tech text-nova shrink-0">{uploadProgress.percent ?? 0}%</span>
                </div>
                <div className="w-full h-1.5 bg-border overflow-hidden">
                  <div
                    className="h-full bg-nova transition-all duration-150"
                    style={{ width: `${Math.max(4, Math.min(100, uploadProgress.percent ?? 0))}%` }}
                  />
                </div>
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept=".jpg,.jpeg,.png,.webp,.avif,image/jpeg,image/png,image/webp,image/avif"
              multiple
              onChange={handleUploadFiles}
              disabled={uploading || replacingIdx !== null || imageAssets.length >= 12}
              className="sr-only"
            />
            <input
              ref={replaceInputRef}
              type="file"
              accept=".jpg,.jpeg,.png,.webp,.avif,image/jpeg,image/png,image/webp,image/avif"
              onChange={handleReplaceFile}
              disabled={uploading || replacingIdx !== null}
              className="sr-only"
            />

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                disabled={uploading || replacingIdx !== null || imageAssets.length >= 12}
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[42px] px-4 border border-nova text-nova text-xs font-bold inline-flex items-center gap-2 hover:bg-nova/10 disabled:opacity-50"
              >
                {uploading ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                {uploading ? 'در حال بارگذاری...' : 'بارگذاری تصویر از دستگاه'}
              </button>
              <span className="text-[11px] text-muted-foreground">JPG / PNG / WebP / AVIF (حداکثر ۵ مگابایت)</span>
            </div>

            <div className="flex flex-wrap sm:flex-nowrap gap-2">
              <input
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addImageByUrl();
                  }
                }}
                dir="ltr"
                placeholder="یا افزودن آدرس مستقیم HTTPS تصویر..."
                className="flex-1 min-w-[200px] h-10 bg-background border border-border px-3 text-xs focus:border-nova outline-none"
              />
              <button
                type="button"
                onClick={addImageByUrl}
                className="h-10 px-3 border border-border text-xs hover:border-nova text-ghost shrink-0"
              >
                افزودن لینک
              </button>
            </div>
          </div>

          {/* رنگ‌ها و سایزها */}
          <div className="grid sm:grid-cols-2 gap-3">
            <In
              label="سایزها (با فاصله)"
              value={f.sizes}
              onChange={(v) => {
                setF({ ...f, sizes: v });
                syncMatrix(f.code, v, f.colors);
              }}
              placeholder="S M L XL"
            />
            <In
              label="رنگ‌ها (با کاما یا ویرگول فارسی)"
              value={f.colors}
              onChange={(v) => {
                setF({ ...f, colors: v });
                syncMatrix(f.code, f.sizes, v);
              }}
              placeholder="مشکی، آبی، قرمز"
            />
          </div>

          {/* ماتریس موجودی سایز × رنگ */}
          <div className="border border-border p-4 space-y-3 bg-card/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-mono-tech text-[10px] text-nova tracking-widest">
                  موجودی ترکیبی سایز × رنگ ({variants.length} تنوع)
                </div>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  موجودی کل محاسبه‌شده: <strong className="text-ghost">{computedTotalStock.toLocaleString('fa-IR')} عدد</strong>
                </p>
              </div>
              {variants.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="number"
                    min="0"
                    value={bulkStock}
                    onChange={(e) => setBulkStock(e.target.value)}
                    placeholder="عدد"
                    className="w-16 h-8 bg-background border border-border px-2 text-xs outline-none focus:border-nova"
                  />
                  <button
                    type="button"
                    onClick={applyBulkStock}
                    className="h-8 px-2.5 border border-border text-[11px] hover:border-nova"
                  >
                    اعمال به همه
                  </button>
                  <button
                    type="button"
                    onClick={regenerateVariantSkus}
                    className="h-8 px-2.5 border border-border text-[11px] hover:border-nova"
                  >
                    بازسازی SKU
                  </button>
                </div>
              )}
            </div>

            {variantsError && (
              <div
                className={`border px-3 py-2 text-xs leading-relaxed ${
                  variantsError.status === 403
                    ? 'border-sport/70 bg-sport/10 text-sport'
                    : 'border-amber-500/60 bg-amber-500/10 text-amber-200'
                }`}
              >
                {variantsError.status === 403 ? 'خطای دسترسی (403): ' : variantsError.status === 404 ? 'یافت نشد (404): ' : 'خطای خواندن تنوع‌ها: '}
                {variantsError.text}
              </div>
            )}

            {variants.length > 0 ? (
              <div className="overflow-x-auto -mx-1 px-1">
                <table className="w-full min-w-[440px] text-xs border-collapse">
                  <thead>
                    <tr className="text-muted-foreground border-b border-border">
                      <th className="text-right p-1.5">رنگ</th>
                      <th className="text-right p-1.5">سایز</th>
                      <th className="text-right p-1.5">کد تنوع (SKU)</th>
                      <th className="text-right p-1.5">موجودی</th>
                      <th className="text-center p-1.5">فعال</th>
                    </tr>
                  </thead>
                  <tbody>
                    {variants.map((v, idx) => (
                      <tr key={v.variantId || idx} className="border-b border-border/50 last:border-0">
                        <td className="p-1.5 font-bold">{v.color || '—'}</td>
                        <td className="p-1.5 font-mono-tech text-nova">{v.size || '—'}</td>
                        <td className="p-1.5">
                          <input
                            value={v.sku}
                            onChange={(e) => updateVariant(idx, { sku: e.target.value.toUpperCase() })}
                            className="w-36 h-8 bg-background border border-border px-2 font-mono-tech text-[11px] focus:border-nova outline-none"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="number"
                            min="0"
                            value={v.stock}
                            onChange={(e) =>
                              updateVariant(idx, { stock: Math.max(0, Math.floor(Number(e.target.value) || 0)) })
                            }
                            className="w-16 h-8 bg-background border border-border px-2 text-xs focus:border-nova outline-none"
                          />
                        </td>
                        <td className="p-1.5 text-center">
                          <input
                            type="checkbox"
                            checked={v.active !== false}
                            onChange={(e) => updateVariant(idx, { active: e.target.checked })}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <In
                label="موجودی کل (محصول تک‌تنوع بدون سایز و رنگ)"
                value={f.stock}
                onChange={(v) => setF({ ...f, stock: v })}
                type="number"
              />
            )}
          </div>

          <TA label="ویژگی‌ها (هر خط یک مورد)" value={f.features} onChange={(v) => setF({ ...f, features: v })} />

          {/* جدول سایزبندی سفارشی */}
          <div>
            <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">جدول سایزبندی سفارشی</label>
            <div className="mt-1.5">
              <SizeChartEditor
                value={f.size_chart}
                sizes={parsedSizes}
                category={f.category}
                useVariants={variants.length > 0}
                onChange={(v) => setF({ ...f, size_chart: v })}
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-5 pt-1">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={f.active}
                onChange={(e) => setF({ ...f, active: e.target.checked })}
              />
              منتشر در فروشگاه (فعال)
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={f.is_new}
                onChange={(e) => setF({ ...f, is_new: e.target.checked })}
              />
              محصول جدید
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={f.is_bestseller}
                onChange={(e) => setF({ ...f, is_bestseller: e.target.checked })}
              />
              پرفروش
            </label>
          </div>

          {formMsg && !formMsg.ok && (
            <div className="flex items-start gap-2 text-xs p-3 border border-sport/40 text-sport bg-sport/5">
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <span>{formMsg.text}</span>
            </div>
          )}

          <button
            disabled={saving || uploading || replacingIdx !== null}
            className="w-full h-14 bg-nova text-white font-bold clip-speed hover:scale-[1.02] transition-transform disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            {saving && <Loader2 size={18} className="animate-spin" />}
            {saving
              ? 'در حال ذخیره در Firestore...'
              : uploading || replacingIdx !== null
                ? 'لطفاً تا پایان آپلود تصویر صبر کنید...'
                : 'ذخیره محصول'}
          </button>
        </form>
      </div>
    </div>
  );
}

function In({ label, value, onChange, required = false, type = 'text', placeholder = '' }) {
  return (
    <div>
      <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">{label}</label>
      <input
        type={type}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        required={required}
        placeholder={placeholder}
        className="w-full mt-1.5 h-11 bg-card/40 border border-border px-3 text-sm focus:border-nova outline-none"
      />
    </div>
  );
}

function TA({ label, value, onChange }) {
  return (
    <div>
      <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">{label}</label>
      <textarea
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        rows={3}
        className="w-full mt-1.5 bg-card/40 border border-border px-3 py-2 text-sm focus:border-nova outline-none resize-none"
      />
    </div>
  );
}