import { useCallback, useEffect, useState } from 'react';
import {
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Save,
  Upload,
  Trash2,
  RefreshCw,
  Image as ImageIcon,
  CreditCard,
  Lock,
} from 'lucide-react';
import { settingsService, DEFAULT_STORE_SETTINGS } from '@/services/settings';
import { storageService } from '@/services/storage';
import MediaStoragePanel from '@/components/admin/MediaStoragePanel';
import { telegramService } from '@/services/telegram';
import { clearStoreSettingsCache } from '@/lib/useStoreSettings';
import { parseTomanInput } from '@/lib/currency';
import SmartImage from '@/components/ui/image';
import TomanInput from '@/components/ui/TomanInput';

const TOMAN_FIELDS = [
  { key: 'post_cost', label: 'هزینه پست' },
  { key: 'tipax_cost', label: 'هزینه تیپاکس' },
  { key: 'free_shipping_threshold', label: 'حداقل مبلغ ارسال رایگان' },
];

const FIELDS = [
  { key: 'store_name', label: 'نام فروشگاه' },
  { key: 'address', label: 'آدرس فروشگاه', area: true },
  { key: 'postal_code', label: 'کد پستی ۱۰ رقمی فروشگاه (برای اینماد — اختیاری تا زمان تأیید)', dir: 'ltr', placeholder: 'مثلاً 9188812345' },
  { key: 'phone', label: 'شماره تماس همراه', dir: 'ltr' },
  { key: 'landline_phone', label: 'تلفن ثابت فروشگاه (الزامی برای اینماد)', dir: 'ltr', placeholder: 'مثلاً 0513xxxxxxx' },
  { key: 'support_email', label: 'ایمیل پشتیبانی (الزامی برای اینماد)', dir: 'ltr', placeholder: 'support@yourdomain.ir' },
  { key: 'instagram_id', label: 'آیدی اینستاگرام', dir: 'ltr' },
  { key: 'instagram_url', label: 'لینک اینستاگرام', dir: 'ltr' },
  { key: 'telegram_channel', label: 'لینک کانال تلگرام (https://t.me/...)', dir: 'ltr' },
  { key: 'hours', label: 'ساعات کاری', area: true },
  { key: 'closed_day', label: 'روز تعطیلی فروشگاه حضوری' },
  { key: 'online_note', label: 'توضیح ثبت سفارش اینترنتی', area: true },
];

const POLICY_FIELDS = [
  { key: 'shipping_note', label: 'شرایط ارسال', area: true },
  { key: 'payment_note', label: 'قوانین پرداخت', area: true },
  { key: 'return_policy', label: 'شرایط تعویض و مرجوعی', area: true },
  { key: 'support_note', label: 'اطلاعات پشتیبانی', area: true },
];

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

export default function StoreSettingsManager() {
  const [form, setForm] = useState(null);
  const [existsInDb, setExistsInDb] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploadingHero, setUploadingHero] = useState(false);
  const [storageStatus, setStorageStatus] = useState(null);
  const [msg, setMsg] = useState(null);
  const [persistedHeroPublicId, setPersistedHeroPublicId] = useState('');

  // Private admin-only bank card settings (stored in storeSettings/payment, never exposed publicly)
  const [payForm, setPayForm] = useState({ cardNumber: '', cardHolder: '', bankName: '' });
  const [payConfigured, setPayConfigured] = useState(false);
  const [payLoading, setPayLoading] = useState(true);
  const [paySaving, setPaySaving] = useState(false);
  const [payMsg, setPayMsg] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await settingsService.getStoreSettings();
      setExistsInDb(res.exists);
      const merged = { ...DEFAULT_STORE_SETTINGS, ...res.data };
      setForm(merged);
      setPersistedHeroPublicId(merged.hero_image_public_id || '');
    } catch (err) {
      setLoadError(friendlyError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadPaymentSettings = useCallback(async () => {
    setPayLoading(true);
    try {
      const res = await telegramService.getPaymentSettings();
      if (res?.ok && res.data) {
        setPayForm({
          cardNumber: res.data.cardNumber || '',
          cardHolder: res.data.cardHolder || '',
          bankName: res.data.bankName || '',
        });
        setPayConfigured(Boolean(res.data.configured));
      } else if (res?.error) {
        setPayMsg({ ok: false, text: res.message || res.error });
      }
    } catch (err) {
      setPayMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setPayLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    loadPaymentSettings();
    storageService
      .getStorageStatus()
      .then((s) => setStorageStatus(s || null))
      .catch(() =>
        setStorageStatus({
          configured: false,
          cloudNameFormatValid: false,
          issueMessageFa: 'خطا در بررسی وضعیت Cloudinary.',
        })
      );
  }, [load, loadPaymentSettings]);

  const savePaymentCard = async () => {
    setPaySaving(true);
    setPayMsg(null);
    try {
      const res = await telegramService.savePaymentSettings(payForm);
      if (res?.ok && res.data) {
        setPayForm({
          cardNumber: res.data.cardNumber || '',
          cardHolder: res.data.cardHolder || '',
          bankName: res.data.bankName || '',
        });
        setPayConfigured(Boolean(res.data.configured));
        setPayMsg({
          ok: true,
          text: 'اطلاعات بانکی در سند محرمانه storeSettings/payment ذخیره شد و در پیام پرداخت ربات تلگرام استفاده می‌شود.',
        });
      } else {
        setPayMsg({ ok: false, text: res?.message || res?.error || 'ذخیره اطلاعات بانکی ناموفق بود.' });
      }
    } catch (err) {
      setPayMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setPaySaving(false);
    }
  };

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const uploadHeroImage = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !form) return;
    setUploadingHero(true);
    setMsg(null);
    try {
      const uploaded = await storageService.uploadImage(file, { scope: 'store' });
      const prevPublicId = form.hero_image_public_id;
      // Only immediately delete an unsaved session upload; never destroy the persisted Hero image before save
      if (prevPublicId && prevPublicId !== persistedHeroPublicId && prevPublicId !== uploaded.publicId) {
        storageService.deleteImage(prevPublicId).catch(() => {});
      }
      setForm((f) => ({
        ...f,
        hero_image: uploaded.url,
        hero_image_public_id: uploaded.publicId || '',
      }));
      setMsg({
        ok: true,
        text: 'تصویر Hero با موفقیت در Cloudinary بارگذاری شد. برای اعمال نهایی روی «ذخیره تنظیمات» کلیک کنید.',
      });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'بارگذاری تصویر Hero ناموفق بود.' });
    } finally {
      setUploadingHero(false);
    }
  };

  const removeHeroImage = async () => {
    if (!form) return;
    const prevPublicId = form.hero_image_public_id;
    setForm((f) => ({ ...f, hero_image: '', hero_image_public_id: '' }));
    if (prevPublicId && prevPublicId !== persistedHeroPublicId) {
      storageService.deleteImage(prevPublicId).catch(() => {});
    }
  };

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setMsg(null);
    const payload = { ...form };
    for (const tf of TOMAN_FIELDS) {
      const parsed = parseTomanInput(form[tf.key], {
        allowEmpty: true,
        allowZero: true,
        fieldLabel: tf.label,
      });
      if (!parsed.ok) {
        setMsg({ ok: false, text: parsed.error });
        setSaving(false);
        return;
      }
      payload[tf.key] = parsed.value ?? 0;
    }
    payload.reservation_minutes = Math.max(15, Math.min(1440, Math.floor(Number(form.reservation_minutes) || 60)));
    try {
      const saved = await settingsService.saveStoreSettings(payload);
      const nextHeroPid = saved.hero_image_public_id || '';
      if (persistedHeroPublicId && persistedHeroPublicId !== nextHeroPid) {
        storageService.deleteImage(persistedHeroPublicId).catch(() => {});
      }
      setPersistedHeroPublicId(nextHeroPid);
      setForm({ ...DEFAULT_STORE_SETTINGS, ...saved });
      setExistsInDb(true);
      clearStoreSettingsCache();
      setMsg({ ok: true, text: 'تنظیمات فروشگاه در Firestore (storeSettings/main) ذخیره شد.' });
    } catch (e) {
      setMsg({ ok: false, text: 'خطا در ذخیره: ' + friendlyError(e) });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="h-40 bg-card animate-pulse" />;
  }

  if (loadError) {
    return (
      <div className="max-w-3xl border border-sport/40 bg-card/40 p-6 text-center space-y-3">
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
    );
  }

  const checklistItems = [
    {
      key: 'db_doc',
      label: 'ذخیره سند تنظیمات اصلی فروشگاه (storeSettings/main)',
      ok: existsInDb,
      hint: existsInDb
        ? 'در Firestore ثبت شده است.'
        : 'هنوز ذخیره نشده است؛ فعلاً مقادیر پیش‌فرض نمایش داده می‌شوند.',
    },
    {
      key: 'postal_code',
      label: 'کد پستی ۱۰ رقمی واقعی فروشگاه',
      ok: /^\d{10}$/.test(String(form?.postal_code || '').trim()),
      hint: 'الزامی برای احراز هویت و شفافیت اینماد (مقدار جعلی ثبت نمی‌شود).',
    },
    {
      key: 'landline_phone',
      label: 'شماره تلفن ثابت فروشگاه',
      ok: Boolean(String(form?.landline_phone || '').trim()),
      hint: 'مورد نیاز برای اطلاعات تماس رسمی و پرونده اینماد.',
    },
    {
      key: 'support_email',
      label: 'ایمیل پشتیبانی فروشگاه',
      ok: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(form?.support_email || '').trim()),
      hint: 'برای مکاتبات رسمی، پیگیری و شکایات مشتریان.',
    },
    {
      key: 'shipping_costs',
      label: 'تأیید هزینه واقعی پست و تیپاکس',
      ok: existsInDb && (Number(form?.post_cost || 0) > 0 || Number(form?.tipax_cost || 0) > 0),
      hint:
        Number(form?.post_cost || 0) === 0 && Number(form?.tipax_cost || 0) === 0
          ? 'هر دو روی ۰ تومان هستند؛ پیش از لانچ هزینه واقعی ارسال یا رایگان بودن آن را تأیید و ذخیره کنید.'
          : 'مبالغ ارسال ثبت شده‌اند.',
    },
    {
      key: 'hero_image',
      label: 'تصویر اصلی صفحه اول (Hero)',
      ok: Boolean(String(form?.hero_image || '').trim()),
      hint: 'تصویر باکیفیت واقعی برند را از طریق Cloudinary بارگذاری کنید.',
    },
    {
      key: 'payment_card',
      label: 'اطلاعات کارت بانکی محرمانه (storeSettings/payment)',
      ok: payConfigured,
      hint: 'برای ارسال اطلاعات پرداخت در بات تلگرام و صفحه پیگیری سفارش‌های تأییدشده ضروری است.',
    },
  ];
  const missingChecklistCount = checklistItems.filter((it) => !it.ok).length;

  return (
    <div className="max-w-3xl space-y-6">
      <div
        className={`border p-4 space-y-3 ${
          missingChecklistCount === 0
            ? 'border-green-500/40 bg-green-500/5'
            : 'border-amber-400/50 bg-amber-500/5'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {missingChecklistCount === 0 ? (
              <CheckCircle2 size={17} className="text-green-400 shrink-0" />
            ) : (
              <AlertTriangle size={17} className="text-amber-300 shrink-0" />
            )}
            <h2 className="font-bold text-sm text-ghost">
              چک‌لیست اطلاعات ضروری پیش از لانچ عمومی
            </h2>
          </div>
          <span
            className={`text-[11px] font-mono-tech px-2 py-0.5 border ${
              missingChecklistCount === 0
                ? 'border-green-500/40 text-green-400'
                : 'border-amber-400/50 text-amber-300'
            }`}
          >
            {missingChecklistCount === 0
              ? 'همه موارد تکمیل است'
              : `${missingChecklistCount} مورد نیازمند تکمیل`}
          </span>
        </div>
        <ul className="space-y-1.5 text-xs">
          {checklistItems.map((it) => (
            <li
              key={it.key}
              className="flex flex-wrap items-start justify-between gap-2 border-b border-border/50 pb-1.5 last:border-0 last:pb-0"
            >
              <div className="min-w-0">
                <span className={it.ok ? 'text-green-300 font-bold' : 'text-ghost font-bold'}>
                  {it.ok ? '✓ ' : '• '}
                  {it.label}
                </span>
                <p className="text-[11px] text-muted-foreground mt-0.5">{it.hint}</p>
              </div>
              <span
                className={`text-[10px] font-mono-tech px-2 py-0.5 border shrink-0 ${
                  it.ok
                    ? 'border-green-500/40 text-green-400 bg-green-500/10'
                    : 'border-amber-400/50 text-amber-300 bg-amber-500/10'
                }`}
              >
                {it.ok ? 'تکمیل' : 'ناقص'}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {!existsInDb && (
        <div className="border border-nova/40 bg-nova/5 p-4 text-xs text-ghost leading-relaxed">
          سند <span className="font-mono-tech text-nova">storeSettings/main</span> هنوز در Firestore ایجاد نشده است (به همین دلیل درخواست مستقیم به این سند فعلاً <span className="font-mono-tech" dir="ltr">404</span> برمی‌گرداند). مقادیر زیر صرفاً پیش‌فرض‌های ایمن نمایشی هستند؛ پس از وارد کردن اطلاعات واقعی، با کلیک روی «ذخیره تنظیمات» سند رسمی فروشگاه ثبت می‌شود.
        </div>
      )}

      {/* اطلاعات بانکی پرداخت تلگرامی (محرمانه — فقط مدیر) */}
      <div className="border border-nova/40 bg-card/30 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CreditCard size={18} className="text-nova" />
            <h2 className="font-fa-display text-xl">اطلاعات بانکی پرداخت تلگرامی (محرمانه)</h2>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-mono-tech px-2.5 py-0.5 border ${
              payConfigured
                ? 'border-green-500/40 text-green-400 bg-green-500/10'
                : 'border-amber-500/40 text-amber-300 bg-amber-500/10'
            }`}
          >
            <Lock size={11} />
            {payLoading ? 'در حال بررسی...' : payConfigured ? 'کامل و فعال' : 'ناقص — نیاز به تکمیل'}
          </span>
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed">
          این اطلاعات فقط در سند محرمانه <span className="font-mono-tech text-nova">storeSettings/payment</span> ذخیره می‌شود (در کد Frontend یا دیتابیس عمومی قرار نمی‌گیرد) و <strong className="text-ghost">تنها پس از تأیید موجودی و سفارش توسط مدیر</strong> در ربات تلگرام برای مشتری ارسال می‌گردد. اگر این اطلاعات ناقص باشد، تأیید سفارش متوقف می‌شود و شماره کارت جعلی ارسال نخواهد شد.
        </p>

        <div className="grid sm:grid-cols-3 gap-3">
          <div>
            <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">
              شماره کارت ۱۶ رقمی
            </label>
            <input
              type="text"
              dir="ltr"
              value={payForm.cardNumber}
              onChange={(e) => setPayForm((p) => ({ ...p, cardNumber: e.target.value }))}
              placeholder="6037-99xx-xxxx-xxxx"
              className="w-full mt-1.5 h-11 bg-background border border-border px-3 text-sm font-mono-tech focus:border-nova outline-none"
            />
          </div>
          <div>
            <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">
              نام و نام خانوادگی دارنده کارت
            </label>
            <input
              type="text"
              value={payForm.cardHolder}
              onChange={(e) => setPayForm((p) => ({ ...p, cardHolder: e.target.value }))}
              placeholder="مثلاً: محمد رضایی"
              className="w-full mt-1.5 h-11 bg-background border border-border px-3 text-sm focus:border-nova outline-none"
            />
          </div>
          <div>
            <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">
              نام بانک
            </label>
            <input
              type="text"
              value={payForm.bankName}
              onChange={(e) => setPayForm((p) => ({ ...p, bankName: e.target.value }))}
              placeholder="مثلاً: بانک ملی / ملت"
              className="w-full mt-1.5 h-11 bg-background border border-border px-3 text-sm focus:border-nova outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={paySaving || payLoading}
            onClick={savePaymentCard}
            className="h-10 px-5 bg-nova text-white text-xs font-bold inline-flex items-center gap-2 hover:opacity-90 disabled:opacity-50"
          >
            {paySaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            ذخیره اطلاعات بانکی تلگرام
          </button>
          {payMsg && (
            <span className={`flex items-center gap-1.5 text-xs ${payMsg.ok ? 'text-green-400' : 'text-sport'}`}>
              {payMsg.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />} {payMsg.text}
            </span>
          )}
        </div>
      </div>

      {/* تصویر اصلی صفحه نخست (Hero) */}
      <div className="border border-border p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-fa-display text-xl">تصویر اصلی صفحه نخست (Hero)</h2>
          {storageStatus && !storageStatus.configured && (
            <span className="text-[11px] font-mono-tech text-sport font-bold">
              {storageStatus.issueCode === 'invalid_cloud_name_format'
                ? 'cloud_name نامعتبر در Secrets'
                : 'پیکربندی Cloudinary ناقص'}
            </span>
          )}
        </div>
        {storageStatus && (!storageStatus.configured || !storageStatus.cloudNameFormatValid) && storageStatus.issueMessageFa && (
          <div className="border border-sport/60 bg-sport/10 text-sport text-xs p-3 leading-relaxed flex items-start gap-2">
            <AlertTriangle size={15} className="shrink-0 mt-0.5" />
            <span>{storageStatus.issueMessageFa}</span>
          </div>
        )}
        <p className="text-xs text-muted-foreground leading-relaxed">
          تصویر اصلی فروشگاه را از این بخش در Cloudinary بارگذاری کنید تا به‌صورت خودکار در صفحه نخست نمایش داده شود.
        </p>

        <div className="border border-border bg-card/40 overflow-hidden aspect-[16/7] relative grid place-items-center">
          {form.hero_image ? (
            <SmartImage
              src={form.hero_image}
              alt="Hero preview"
              width={1200}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="text-center p-4">
              <ImageIcon size={24} className="text-muted-foreground mx-auto mb-2" />
              <p className="font-mono-tech text-xs text-muted-foreground">NO HERO IMAGE SET</p>
              <p className="text-[11px] text-muted-foreground mt-1">
                تا زمان بارگذاری تصویر، صفحه اصلی با پس‌زمینه تیره استاندارد NOVA SPORT نمایش داده می‌شود.
              </p>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="min-h-[42px] px-4 border border-nova text-nova text-xs font-bold inline-flex items-center gap-2 cursor-pointer hover:bg-nova/10">
            {uploadingHero ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
            {uploadingHero ? 'در حال بارگذاری...' : 'بارگذاری تصویر Hero'}
            <input
              type="file"
              accept=".jpg,.jpeg,.png,.webp,.avif,image/jpeg,image/png,image/webp,image/avif"
              onChange={uploadHeroImage}
              disabled={uploadingHero}
              className="sr-only"
            />
          </label>
          {form.hero_image && (
            <button
              type="button"
              onClick={removeHeroImage}
              className="h-10 px-4 border border-sport text-sport text-xs font-bold inline-flex items-center gap-2 hover:bg-sport/10"
            >
              <Trash2 size={14} /> حذف تصویر Hero
            </button>
          )}
        </div>

        <Field
          label="یا آدرس مستقیم تصویر Hero (HTTPS)"
          value={form.hero_image}
          onChange={(v) => setForm((f) => ({ ...f, hero_image: v, hero_image_public_id: '' }))}
        />
      </div>

      <div className="border border-border p-5 space-y-4">
        <h2 className="font-fa-display text-xl">اطلاعات فروشگاه</h2>
        <p className="text-xs text-muted-foreground">
          این اطلاعات یک منبع مشترک دارد و در نوار بالا، فوتر، صفحه تماس، صفحه اصلی و صفحات قوانین نمایش داده می‌شود.
        </p>
        {FIELDS.map((f) => (
          <Field
            key={f.key}
            label={f.label}
            value={form[f.key]}
            area={f.area}
            dir={f.dir}
            placeholder={f.placeholder}
            onChange={(v) => set(f.key, v)}
          />
        ))}
      </div>

      <div className="border border-border p-5 space-y-4">
        <h2 className="font-fa-display text-xl">هزینه ارسال و مهلت رزرو موجودی</h2>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <TomanField label="هزینه پست (تومان)" value={form.post_cost} onChange={(v) => set('post_cost', v)} />
          <TomanField label="هزینه تیپاکس (تومان)" value={form.tipax_cost} onChange={(v) => set('tipax_cost', v)} />
          <TomanField
            label="حداقل مبلغ ارسال رایگان (تومان)"
            value={form.free_shipping_threshold}
            onChange={(v) => set('free_shipping_threshold', v)}
          />
          <Field
            label="مهلت رزرو سفارش پرداخت‌نشده (دقیقه)"
            value={form.reservation_minutes}
            type="number"
            onChange={(v) => set('reservation_minutes', v)}
          />
        </div>
        <p className="text-[11px] text-muted-foreground leading-relaxed">
          اگر هزینه ارسال صفر بماند، هزینه واقعی پس از تأیید توسط مدیر در سفارش ثبت می‌شود. مهلت رزرو موجودی بین ۱۵ تا ۱۴۴۰ دقیقه (پیش‌فرض ۶۰ دقیقه) قابل تنظیم است؛ پس از انقضا، سفارش‌های پرداخت‌نشده قابل لغو و آزادسازی موجودی هستند.
        </p>
      </div>

      <div className="border border-border p-5 space-y-4">
        <h2 className="font-fa-display text-xl">قوانین و پشتیبانی</h2>
        {POLICY_FIELDS.map((f) => (
          <Field key={f.key} label={f.label} value={form[f.key]} area onChange={(v) => set(f.key, v)} />
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={save}
          disabled={saving || uploadingHero}
          className="h-12 px-6 bg-nova text-white font-bold flex items-center gap-2 clip-speed hover:scale-105 transition-transform disabled:opacity-50"
        >
          {saving ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />} ذخیره تنظیمات
        </button>
        {msg && (
          <span className={`flex items-center gap-2 text-sm ${msg.ok ? 'text-green-400' : 'text-sport'}`}>
            {msg.ok ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />} {msg.text}
          </span>
        )}
      </div>

      <MediaStoragePanel />
    </div>
  );
}

function Field({ label, value, onChange, area = false, type = 'text', dir = undefined, placeholder = undefined }) {
  return (
    <div>
      <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">{label}</label>
      {area ? (
        <textarea
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          rows={3}
          dir={dir}
          placeholder={placeholder}
          className="w-full mt-1.5 bg-card/40 border border-border px-3 py-2 text-sm focus:border-nova outline-none resize-none"
        />
      ) : (
        <input
          type={type}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          dir={dir}
          placeholder={placeholder}
          className="w-full mt-1.5 h-11 bg-card/40 border border-border px-3 text-sm focus:border-nova outline-none"
        />
      )}
    </div>
  );
}

function TomanField({ label, value, onChange }) {
  return (
    <TomanInput
      label={label}
      fieldLabel={label}
      value={value}
      onChange={onChange}
      placeholder="مثلاً 65,000"
      allowEmpty
      allowZero
      showPreview
    />
  );
}