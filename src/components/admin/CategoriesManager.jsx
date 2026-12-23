import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Trash2,
  Pencil,
  X,
  Upload,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  RotateCcw,
  RefreshCw,
  Sparkles,
  Package,
} from 'lucide-react';
import {
  categoriesService,
  slugifyCategory,
  sanitizeSlugDraft,
  matchProductCategory,
  mergeWithDefaultCategories,
  STARTER_CATEGORIES,
} from '@/services/categories';
import { storageService } from '@/services/storage';
import { useAuth } from '@/lib/AuthContext';
import SmartImage from '@/components/ui/image';
import CategoryVisual from '@/components/CategoryVisual';

const EMPTY = {
  name: '',
  slug: '',
  description: '',
  image: '',
  imagePublicId: '',
  icon: '',
  sortOrder: 100,
  active: true,
};

const QUICK_ICONS = ['⚡', '👕', '🔥', '🏃', '💨', '💪', '🧥', '🎒'];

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
  return raw || 'خطایی رخ داد. لطفاً دوباره تلاش کنید.';
}

export default function CategoriesManager({ products = [], onChanged }) {
  const { firestoreAuthReady } = useAuth();
  const [cats, setCats] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [showDeleted, setShowDeleted] = useState(false);
  const [editing, setEditing] = useState(null);
  const [slugTouched, setSlugTouched] = useState(false);
  const [originalSlug, setOriginalSlug] = useState('');
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [confirmPermanentId, setConfirmPermanentId] = useState(null);
  const [msg, setMsg] = useState(null);
  const [storageStatus, setStorageStatus] = useState(null);
  const [originalPublicId, setOriginalPublicId] = useState('');
  const [sessionUploadedIds, setSessionUploadedIds] = useState([]);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!firestoreAuthReady) {
      setCats([]);
      setLoadError('برای مدیریت دسته‌بندی‌ها، ابتدا اتصال مدیریتی Firestore را از راهنمای بالای صفحه فعال کنید.');
      setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    setLoadError('');
    try {
      const list = await categoriesService.getAllCategoriesAdmin({ includeDeleted: true });
      setCats(list);
    } catch (err) {
      setLoadError(friendlyError(err));
    } finally {
      setLoading(false);
    }
  }, [firestoreAuthReady]);

  useEffect(() => {
    load();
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
  }, [load]);

  const mergedVisibleCats = useMemo(() => {
    const activeNonDeleted = cats.filter((c) => !c.deleted);
    return mergeWithDefaultCategories(activeNonDeleted, { includeOther: true });
  }, [cats]);

  const productCountByCatKey = useMemo(() => {
    const counts = new Map();
    const nonDeletedProducts = (products || []).filter((p) => !p.deleted);
    const listToCount = [...mergedVisibleCats, ...cats.filter((c) => c.deleted)];
    for (const c of listToCount) {
      const total = nonDeletedProducts.filter((p) => matchProductCategory(p, c, mergedVisibleCats)).length;
      const active = nonDeletedProducts.filter((p) => p.active && matchProductCategory(p, c, mergedVisibleCats)).length;
      counts.set(c.id || c.slug, { total, active });
    }
    return counts;
  }, [cats, mergedVisibleCats, products]);

  const missingStarterCount = useMemo(() => {
    const activeSlugs = new Set(cats.filter((c) => !c.deleted).map((c) => c.slug.toLowerCase()));
    return STARTER_CATEGORIES.filter((tpl) => !activeSlugs.has(tpl.slug.toLowerCase())).length;
  }, [cats]);

  const openEditor = (cat) => {
    const isRealDoc = Boolean(cat && cat.id && !cat.isVirtualDefault && cat.id !== '__other__');
    const nextOrder = mergedVisibleCats.length * 10 + 10;
    const next = cat
      ? {
          ...EMPTY,
          ...cat,
          id: isRealDoc ? cat.id : undefined,
          sortOrder: cat.sortOrder ?? 100,
        }
      : { ...EMPTY, sortOrder: nextOrder };
    setEditing(next);
    setSlugTouched(Boolean(cat?.slug));
    setOriginalSlug(isRealDoc ? cat.slug || '' : '');
    setOriginalPublicId(next.imagePublicId || '');
    setSessionUploadedIds([]);
    setMsg(null);
  };

  const cancelEditor = () => {
    sessionUploadedIds.forEach((pid) => {
      if (pid && pid !== originalPublicId) {
        storageService.deleteImage(pid).catch(() => {});
      }
    });
    setSessionUploadedIds([]);
    setOriginalPublicId('');
    setOriginalSlug('');
    setSlugTouched(false);
    setEditing(null);
  };

  const handleImageUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !editing) return;
    setUploading(true);
    setMsg(null);
    try {
      const uploaded = await storageService.uploadImage(file, { scope: 'categories' });
      const prevPublicId = editing.imagePublicId;
      if (prevPublicId && prevPublicId !== originalPublicId && prevPublicId !== uploaded.publicId) {
        storageService.deleteImage(prevPublicId).catch(() => {});
      }
      if (uploaded.publicId) {
        setSessionUploadedIds((prev) => [...new Set([...prev, uploaded.publicId])]);
      }
      setEditing((prev) => ({
        ...prev,
        image: uploaded.url,
        imagePublicId: uploaded.publicId || '',
      }));
      setMsg({ ok: true, text: 'تصویر دسته‌بندی بارگذاری شد. برای ثبت نهایی روی «ذخیره تغییرات» کلیک کنید.' });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'بارگذاری تصویر ناموفق بود.' });
    } finally {
      setUploading(false);
    }
  };

  const removeCoverImage = async () => {
    if (!editing) return;
    const currentPid = editing.imagePublicId;
    setEditing((prev) => ({ ...prev, image: '', imagePublicId: '' }));
    if (currentPid && currentPid !== originalPublicId) {
      storageService.deleteImage(currentPid).catch(() => {});
      setSessionUploadedIds((prev) => prev.filter((id) => id !== currentPid));
    }
  };

  const save = async (e) => {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    setMsg(null);
    try {
      const normalizedSlug = slugifyCategory(editing.slug || editing.name);
      const payload = { ...editing, slug: normalizedSlug };
      const finalPublicId = payload.imagePublicId || '';
      let migratedCount = 0;

      if (editing.id) {
        const updated = await categoriesService.updateCategory(editing.id, payload);
        migratedCount = Number(updated?.migratedProductsCount || 0);
      } else {
        await categoriesService.createCategory(payload);
      }

      if (originalPublicId && originalPublicId !== finalPublicId) {
        storageService.deleteImage(originalPublicId).catch(() => {});
      }
      sessionUploadedIds.forEach((pid) => {
        if (pid && pid !== finalPublicId) {
          storageService.deleteImage(pid).catch(() => {});
        }
      });
      setSessionUploadedIds([]);
      setOriginalPublicId('');
      setOriginalSlug('');
      setSlugTouched(false);
      setEditing(null);
      setMsg({
        ok: true,
        text:
          migratedCount > 0
            ? `دسته‌بندی ذخیره شد و ${migratedCount.toLocaleString('fa-IR')} محصول به شناسه جدید همگام‌سازی شدند.`
            : 'دسته‌بندی با موفقیت در Firestore ذخیره شد.',
      });
      await load({ silent: true });
      onChanged?.();
    } catch (err) {
      setMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleSeedStarters = async () => {
    if (seeding) return;
    setSeeding(true);
    setMsg(null);
    try {
      const res = await categoriesService.seedStarterCategories();
      if (res.createdCount > 0) {
        setMsg({
          ok: true,
          text: `${res.createdCount.toLocaleString('fa-IR')} دسته‌بندی استاندارد پوشاک ورزشی با موفقیت اضافه شد.`,
        });
      } else {
        setMsg({ ok: true, text: 'همه دسته‌بندی‌های پیشنهادی از قبل موجود هستند.' });
      }
      await load({ silent: true });
      onChanged?.();
    } catch (err) {
      setMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setSeeding(false);
    }
  };

  const toggleActive = async (c) => {
    setBusyId(c.id);
    setMsg(null);
    try {
      await categoriesService.setCategoryActive(c.id, !c.active);
      setMsg({
        ok: true,
        text: !c.active
          ? `دسته «${c.name}» فعال شد و در فروشگاه نمایش داده می‌شود.`
          : `دسته «${c.name}» غیرفعال شد.`,
      });
      await load({ silent: true });
      onChanged?.();
    } catch (err) {
      setMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId(null);
    }
  };

  const confirmSoftDelete = async (c) => {
    setBusyId(c.id);
    setMsg(null);
    try {
      await categoriesService.softDeleteCategory(c.id);
      setConfirmDeleteId(null);
      setMsg({ ok: true, text: `دسته «${c.name}» غیرفعال و آرشیو (حذف امن) شد.` });
      await load({ silent: true });
      onChanged?.();
    } catch (err) {
      setMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId(null);
    }
  };

  const restore = async (c) => {
    setBusyId(c.id);
    setMsg(null);
    try {
      await categoriesService.restoreCategory(c.id);
      setMsg({ ok: true, text: `دسته «${c.name}» بازیابی و فعال شد.` });
      await load({ silent: true });
      onChanged?.();
    } catch (err) {
      setMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId(null);
    }
  };

  const confirmPermanentDelete = async (c) => {
    setBusyId(c.id);
    setMsg(null);
    try {
      await categoriesService.permanentDeleteCategory(c.id);
      if (c.imagePublicId) {
        storageService.deleteImage(c.imagePublicId).catch(() => {});
      }
      setConfirmPermanentId(null);
      setMsg({ ok: true, text: `دسته «${c.name}» به‌صورت دائمی حذف شد.` });
      await load({ silent: true });
      onChanged?.();
    } catch (err) {
      setMsg({ ok: false, text: friendlyError(err) });
    } finally {
      setBusyId(null);
    }
  };

  const visibleCats = showDeleted
    ? [...mergedVisibleCats, ...cats.filter((c) => c.deleted)]
    : mergedVisibleCats;
  const activeCount = mergedVisibleCats.length;
  const deletedCount = cats.filter((c) => c.deleted).length;
  const editingProductCount = editing?.id ? (productCountByCatKey.get(editing.id)?.total || 0) : 0;
  const slugWillChange = Boolean(
    editing?.id &&
      originalSlug &&
      slugifyCategory(editing.slug || editing.name) &&
      slugifyCategory(editing.slug || editing.name) !== originalSlug
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-muted-foreground">
            دسته‌بندی‌های فعال ({activeCount.toLocaleString('fa-IR')}) به‌صورت خودکار در صفحه اصلی، کاتالوگ و فرم محصولات همگام می‌شوند.
          </p>
          {deletedCount > 0 && (
            <button
              type="button"
              onClick={() => setShowDeleted((v) => !v)}
              className="mt-1.5 text-[11px] font-mono-tech text-nova underline underline-offset-4"
            >
              {showDeleted ? 'پنهان کردن دسته‌های آرشیوشده' : `نمایش دسته‌های آرشیوشده (${deletedCount.toLocaleString('fa-IR')})`}
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {firestoreAuthReady && missingStarterCount > 0 && (
            <button
              type="button"
              onClick={handleSeedStarters}
              disabled={seeding}
              className="shrink-0 h-11 px-4 border border-nova text-nova text-xs font-bold flex items-center gap-2 hover:bg-nova/10 transition-colors disabled:opacity-50"
            >
              {seeding ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
              افزودن دسته‌های پیشنهادی ({missingStarterCount.toLocaleString('fa-IR')})
            </button>
          )}
          <button
            type="button"
            onClick={() => openEditor(null)}
            className="shrink-0 h-11 px-4 bg-nova text-white font-bold flex items-center gap-2 clip-speed hover:scale-105 transition-transform"
          >
            <Plus size={16} /> دسته جدید
          </button>
        </div>
      </div>

      {editing && (
        <form onSubmit={save} className="border border-border bg-card/40 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-fa-display text-lg">{editing.id ? 'ویرایش دسته‌بندی' : 'دسته‌بندی جدید'}</h3>
            <button type="button" onClick={cancelEditor} className="text-muted-foreground hover:text-ghost">
              <X size={18} />
            </button>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <Field
              label="نام دسته *"
              value={editing.name}
              onChange={(v) =>
                setEditing((prev) => ({
                  ...prev,
                  name: v,
                  slug: slugTouched ? prev.slug : slugifyCategory(v),
                }))
              }
              placeholder="لگ ورزشی"
            />
            <div>
              <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">
                شناسه انگلیسی (slug) *
              </label>
              <input
                value={editing.slug || ''}
                dir="ltr"
                onChange={(e) => {
                  const nextVal = sanitizeSlugDraft(e.target.value);
                  setSlugTouched(Boolean(nextVal));
                  setEditing((prev) => ({ ...prev, slug: nextVal }));
                }}
                onBlur={() => {
                  setEditing((prev) =>
                    prev ? { ...prev, slug: slugifyCategory(prev.slug || prev.name) } : prev
                  );
                }}
                placeholder="legging یا sports-bra"
                className="w-full mt-1.5 h-11 bg-background border border-border px-3 text-sm font-mono-tech focus:border-nova outline-none"
              />
            </div>
            <div>
              <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">
                ترتیب نمایش (کوچک‌تر = بالاتر)
              </label>
              <input
                type="text"
                inputMode="numeric"
                dir="ltr"
                value={editing.sortOrder ?? ''}
                onChange={(e) => setEditing((prev) => ({ ...prev, sortOrder: e.target.value }))}
                placeholder="10"
                className="w-full mt-1.5 h-11 bg-background border border-border px-3 text-sm font-mono-tech focus:border-nova outline-none"
              />
            </div>
            <div>
              <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">
                آیکون / نماد (اختیاری)
              </label>
              <input
                value={editing.icon || ''}
                onChange={(e) => setEditing((prev) => ({ ...prev, icon: e.target.value }))}
                placeholder="⚡"
                className="w-full mt-1.5 h-11 bg-background border border-border px-3 text-sm focus:border-nova outline-none"
              />
              <div className="flex flex-wrap gap-1 mt-1.5">
                {QUICK_ICONS.map((ic) => (
                  <button
                    key={ic}
                    type="button"
                    onClick={() => setEditing((prev) => ({ ...prev, icon: ic }))}
                    className={`w-7 h-7 text-sm border transition-colors ${
                      editing.icon === ic ? 'border-nova bg-nova/15' : 'border-border hover:border-nova/60'
                    }`}
                  >
                    {ic}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {slugWillChange && editingProductCount > 0 && (
            <div className="border border-amber-400/50 bg-amber-500/10 text-amber-200 text-xs p-3 flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5 text-amber-300" />
              <span>
                با تغییر شناسه از <span className="font-mono-tech" dir="ltr">{originalSlug}</span> به{' '}
                <span className="font-mono-tech" dir="ltr">{slugifyCategory(editing.slug || editing.name)}</span>،{' '}
                {editingProductCount.toLocaleString('fa-IR')} محصول متصل به این دسته به‌طور خودکار به شناسه جدید منتقل می‌شوند.
              </span>
            </div>
          )}

          <Field
            label="توضیح کوتاه دسته‌بندی (نمایش در صفحه اصلی و کاتالوگ)"
            value={editing.description}
            onChange={(v) => setEditing((prev) => ({ ...prev, description: v }))}
            placeholder="لگ‌های کشی و فرم‌دهنده مناسب تمرین"
          />

          <div className="border border-border p-3 space-y-3 bg-background/40">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">
                تصویر کاور دسته‌بندی (CLOUDINARY)
              </span>
              {storageStatus && storageStatus.ready === false && (
                <span className="text-[11px] text-sport font-bold">
                  {storageStatus.issueCode === 'invalid_cloud_name_format'
                    ? 'cloud_name نامعتبر در Secrets'
                    : 'پیکربندی Cloudinary ناقص'}
                </span>
              )}
            </div>
            {storageStatus && (storageStatus.configured === false || storageStatus.ready === false || (storageStatus.provider !== 'r2' && storageStatus.cloudNameFormatValid === false)) && storageStatus.issueMessageFa && (
              <div className="border border-sport/60 bg-sport/10 text-sport text-xs p-2.5 leading-relaxed flex items-start gap-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>{storageStatus.issueMessageFa}</span>
              </div>
            )}

            {editing.image ? (
              <div className="flex items-center gap-3">
                <div className="w-20 h-20 border border-border overflow-hidden bg-card shrink-0">
                  <SmartImage src={editing.image} alt={editing.name} width={200} className="w-full h-full object-cover" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-mono-tech text-[11px] text-muted-foreground truncate" dir="ltr">
                    {editing.image}
                  </p>
                  <button
                    type="button"
                    onClick={removeCoverImage}
                    className="mt-2 h-8 px-3 border border-sport text-sport text-xs hover:bg-sport/10"
                  >
                    حذف تصویر
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-3">
                <CategoryVisual category={editing} width={160} className="w-16 h-16 border border-border shrink-0" />
                <p className="text-xs text-muted-foreground leading-relaxed">
                  تصویر سفارشی بارگذاری نشده است؛ در صورت هماهنگی نام یا شناسه دسته با دسته‌های پیش‌فرض (لگ، نیم‌تنه، ست، سوییشرت، تیشرت، تاپ، شلوارک)، تصویر استودیویی استاندارد به‌طور خودکار نمایش داده می‌شود.
                </p>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <label className="min-h-[42px] px-4 border border-nova text-nova text-xs font-bold inline-flex items-center gap-2 cursor-pointer hover:bg-nova/10">
                {uploading ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                {uploading ? 'در حال بارگذاری...' : 'بارگذاری از دستگاه'}
                <input
                  type="file"
                  accept=".jpg,.jpeg,.png,.webp,.avif,image/jpeg,image/png,image/webp,image/avif"
                  onChange={handleImageUpload}
                  disabled={uploading}
                  className="sr-only"
                />
              </label>
              <span className="text-[11px] text-muted-foreground">JPG / PNG / WebP / AVIF (حداکثر ۵ مگابایت)</span>
            </div>

            <Field
              label="یا آدرس مستقیم تصویر (HTTPS)"
              value={editing.image}
              onChange={(v) => setEditing((prev) => ({ ...prev, image: v, imagePublicId: '' }))}
              placeholder="https://res.cloudinary.com/..."
              dir="ltr"
            />
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={editing.active !== false}
              onChange={(e) => setEditing((prev) => ({ ...prev, active: e.target.checked }))}
            />
            نمایش در فروشگاه (فعال)
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button
              disabled={saving || uploading}
              className="h-11 px-5 bg-nova text-white font-bold hover:scale-[1.02] transition-transform disabled:opacity-50 inline-flex items-center gap-2"
            >
              {saving && <Loader2 size={15} className="animate-spin" />}
              {editing.id ? 'ذخیره تغییرات' : 'افزودن دسته'}
            </button>
            <button
              type="button"
              onClick={cancelEditor}
              className="h-11 px-4 border border-border text-xs text-muted-foreground hover:text-ghost"
            >
              انصراف
            </button>
          </div>
        </form>
      )}

      {msg && (
        <div
          className={`flex items-start gap-2 text-xs p-3 border ${
            msg.ok ? 'border-green-500/40 text-green-400 bg-green-500/5' : 'border-sport/40 text-sport bg-sport/5'
          }`}
        >
          {msg.ok ? (
            <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle size={15} className="shrink-0 mt-0.5" />
          )}
          <span>{msg.text}</span>
        </div>
      )}

      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-16 bg-card animate-pulse" />
          ))}
        </div>
      ) : loadError ? (
        <div className="border border-sport/40 bg-card/40 p-6 text-center space-y-3">
          <AlertTriangle size={22} className="text-sport mx-auto" />
          <p className="text-sm text-ghost">{loadError}</p>
          <button
            type="button"
            onClick={() => load()}
            className="h-10 px-4 border border-nova text-nova text-xs font-bold inline-flex items-center gap-2"
          >
            <RefreshCw size={14} /> تلاش مجدد
          </button>
        </div>
      ) : visibleCats.length === 0 ? (
        <div className="text-center py-14 px-5 border border-border bg-card/40 space-y-4">
          <div>
            <p className="font-mono-tech text-sm text-muted-foreground">NO CATEGORIES</p>
            <p className="text-xs text-muted-foreground mt-2">
              هنوز دسته‌بندی فعالی در فروشگاه ثبت نشده است. می‌توانید به‌صورت دستی دسته بسازید یا دسته‌بندی‌های استاندارد پوشاک ورزشی را با یک کلیک اضافه کنید.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={handleSeedStarters}
              disabled={seeding}
              className="h-11 px-5 bg-nova text-white text-xs font-bold inline-flex items-center gap-2 clip-speed hover:scale-105 transition-transform disabled:opacity-50"
            >
              {seeding ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
              ایجاد ۷ دسته پیش‌فرض (لگ، نیم‌تنه، ست، سوییشرت، تیشرت، تاپ، شلوارک)
            </button>
            <button
              type="button"
              onClick={() => openEditor(null)}
              className="h-11 px-4 border border-border text-xs font-bold hover:border-nova inline-flex items-center gap-2"
            >
              <Plus size={15} /> ساخت دسته دستی
            </button>
          </div>
        </div>
      ) : (
        <div className="border border-border">
          {visibleCats.map((c) => {
            const counts = productCountByCatKey.get(c.id || c.slug) || { total: 0, active: 0 };
            const isBusy = busyId === c.id;
            const isVirtual = Boolean(c.isVirtualDefault);
            return (
              <div
                key={c.id || c.slug}
                className={`p-3 border-b border-border last:border-0 hover:bg-card/40 ${
                  c.deleted ? 'opacity-65' : ''
                }`}
              >
                <div className="flex flex-wrap items-center gap-3">
                  <CategoryVisual category={c} width={120} className="w-12 h-12 border border-border shrink-0" />

                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold">{c.isOther ? `${c.name} (...)` : c.name}</span>
                      {c.deleted ? (
                        <span className="text-[10px] px-1.5 py-0.5 border border-sport text-sport">
                          آرشیوشده
                        </span>
                      ) : isVirtual ? (
                        <span className="text-[10px] px-1.5 py-0.5 border border-nova/50 text-nova bg-nova/10">
                          پیش‌فرض آماده
                        </span>
                      ) : (
                        <span
                          className={`text-[10px] px-1.5 py-0.5 border ${
                            c.active
                              ? 'border-green-500 text-green-400'
                              : 'border-muted-foreground text-muted-foreground'
                          }`}
                        >
                          {c.active ? 'فعال' : 'غیرفعال'}
                        </span>
                      )}
                      <span className="text-[10px] px-1.5 py-0.5 border border-border text-muted-foreground inline-flex items-center gap-1 tabular-nums">
                        <Package size={10} />
                        {counts.total.toLocaleString('fa-IR')} محصول
                      </span>
                      <span className="text-[10px] text-muted-foreground tabular-nums">
                        ترتیب: {(c.sortOrder ?? 100).toLocaleString('fa-IR')}
                      </span>
                    </div>
                    <div className="font-mono-tech text-xs text-muted-foreground truncate mt-0.5">
                      <span dir="ltr">{c.slug}</span>
                      {c.description ? ` · ${c.description}` : ''}
                    </div>
                  </div>

                  {c.deleted ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => restore(c)}
                        className="h-9 px-3 border border-nova text-nova text-xs flex items-center gap-1.5 hover:bg-nova/10 disabled:opacity-50"
                      >
                        <RotateCcw size={14} /> بازیابی
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setConfirmPermanentId(confirmPermanentId === c.id ? null : c.id)}
                        className="h-9 px-3 border border-sport/60 text-sport text-xs flex items-center gap-1.5 hover:bg-sport/10 disabled:opacity-50"
                      >
                        <Trash2 size={13} /> حذف دائمی
                      </button>
                    </div>
                  ) : isVirtual ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openEditor(c)}
                        className="text-xs px-3 h-9 border border-nova text-nova hover:bg-nova/10 inline-flex items-center gap-1.5"
                        title="ویرایش و ذخیره این دسته‌بندی پیش‌فرض در دیتابیس"
                      >
                        <Pencil size={13} /> ویرایش / سفارشی‌سازی
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => toggleActive(c)}
                        className="text-xs px-3 h-9 border border-border hover:border-nova disabled:opacity-50"
                      >
                        {c.active ? 'غیرفعال‌سازی' : 'فعال‌سازی'}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditor(c)}
                        className="w-9 h-9 grid place-items-center border border-border hover:border-nova text-nova"
                        aria-label="ویرایش دسته"
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(confirmDeleteId === c.id ? null : c.id)}
                        className="w-9 h-9 grid place-items-center border border-border hover:border-sport text-sport"
                        aria-label="حذف دسته"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  )}
                </div>

                {confirmDeleteId === c.id && (
                  <div className="mt-3 pt-3 border-t border-border flex flex-wrap items-center justify-between gap-2 bg-sport/5 px-3 py-2">
                    <span className="text-xs text-ghost">
                      دسته «{c.name}» غیرفعال و آرشیو (Soft Delete) شود؟
                      {counts.total > 0 && (
                        <strong className="text-amber-300 mr-1">
                          ({counts.total.toLocaleString('fa-IR')} محصول متصل دارد و پس از آرشیو بدون دسته‌بندی فعال نمایش داده می‌شوند)
                        </strong>
                      )}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => confirmSoftDelete(c)}
                        className="h-8 px-3 bg-sport text-white text-xs font-bold disabled:opacity-50"
                      >
                        تأیید حذف امن
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="h-8 px-3 border border-border text-xs"
                      >
                        انصراف
                      </button>
                    </div>
                  </div>
                )}

                {confirmPermanentId === c.id && (
                  <div className="mt-3 pt-3 border-t border-border flex flex-wrap items-center justify-between gap-2 bg-sport/10 px-3 py-2">
                    <span className="text-xs text-ghost">
                      دسته آرشیوشده «{c.name}» برای همیشه از دیتابیس حذف شود؟ این عمل قابل بازگشت نیست.
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => confirmPermanentDelete(c)}
                        className="h-8 px-3 bg-sport text-white text-xs font-bold disabled:opacity-50"
                      >
                        حذف دائمی
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmPermanentId(null)}
                        className="h-8 px-3 border border-border text-xs"
                      >
                        انصراف
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Field({ label, value, onChange, placeholder = '', dir = 'rtl' }) {
  return (
    <div>
      <label className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">{label}</label>
      <input
        value={value || ''}
        dir={dir}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full mt-1.5 h-11 bg-background border border-border px-3 text-sm focus:border-nova outline-none"
      />
    </div>
  );
}
