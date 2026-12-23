import {
  collection,
  doc,
  getDoc,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  serverTimestamp,
  deleteField,
} from 'firebase/firestore';
import { db, OperationType, handleFirestoreError } from '@/lib/firebase';
import { toAsciiDigits } from '@/lib/currency';

const COLLECTION = 'categories';
const PRODUCTS_COLLECTION = 'products';
const SLUG_RE = /^[a-z0-9-]+$/;

const PERSIAN_TO_LATIN = {
  'آ': 'a', 'ا': 'a', 'أ': 'a', 'إ': 'a', 'ب': 'b', 'پ': 'p', 'ت': 't', 'ث': 's',
  'ج': 'j', 'چ': 'ch', 'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z',
  'ژ': 'zh', 'س': 's', 'ش': 'sh', 'ص': 's', 'ض': 'z', 'ط': 't', 'ظ': 'z', 'ع': 'a',
  'غ': 'gh', 'ف': 'f', 'ق': 'gh', 'ک': 'k', 'ك': 'k', 'گ': 'g', 'ل': 'l', 'م': 'm',
  'ن': 'n', 'و': 'v', 'ؤ': 'v', 'ه': 'h', 'ة': 'h', 'ی': 'y', 'ي': 'y', 'ئ': 'y',
  '\u200c': '-',
};

const PERSIAN_SLUG_GLOSSARY = [
  [/نیم[\s\u200c]*تنه/g, 'sports-bra'],
  [/سوتین/g, 'bra'],
  [/تی[\s\u200c]*شرت/g, 'tshirt'],
  [/تیشرت/g, 'tshirt'],
  [/سوییشرت|سویشرت/g, 'sweatshirt'],
  [/هودی/g, 'hoodie'],
  [/لگینگ|لگ/g, 'legging'],
  [/(?:^|[\s\u200c])لک(?=$|[\s\u200c])/g, ' legging '],
  [/ساپورت/g, 'legging'],
  [/شورتک|شورت/g, 'shorts'],
  [/شلوارک/g, 'shorts'],
  [/شلوار/g, 'pants'],
  [/جاگر/g, 'jogger'],
  [/تاپ/g, 'top'],
  [/ست/g, 'set'],
  [/کاپشن/g, 'jacket'],
  [/ژاکت/g, 'jacket'],
  [/کفش|کتونی|کتانی/g, 'shoes'],
  [/اکسسوری/g, 'accessories'],
  [/جوراب/g, 'socks'],
  [/کلاه/g, 'cap'],
  [/ساک|کوله/g, 'bag'],
  [/ورزشی/g, 'sport'],
  [/زنانه/g, 'women'],
  [/مردانه/g, 'men'],
];

export const STARTER_CATEGORIES = [
  {
    name: 'لگ',
    slug: 'legging',
    description: 'لگ‌های کشی، فاق بلند و فرم‌دهنده مناسب تمرین',
    icon: '',
    sortOrder: 10,
    active: true,
  },
  {
    name: 'نیم‌تنه',
    slug: 'sports-bra',
    description: 'نیم‌تنه‌های ورزشی با فرم‌دهی و ساپورت استاندارد',
    icon: '',
    sortOrder: 20,
    active: true,
  },
  {
    name: 'ست',
    slug: 'sports-set',
    description: 'ست‌های دو‌تکه و هماهنگ باشگاهی و تمرینی',
    icon: '',
    sortOrder: 30,
    active: true,
  },
  {
    name: 'سوییشرت',
    slug: 'sweatshirt',
    description: 'سوییشرت و دورس ورزشی مناسب گرم‌کردن و فصل سرد',
    icon: '',
    sortOrder: 40,
    active: true,
  },
  {
    name: 'تیشرت',
    slug: 'tshirt',
    description: 'تیشرت‌های تنفس‌پذیر و ضدتعریق تمرینی',
    icon: '',
    sortOrder: 50,
    active: true,
  },
  {
    name: 'تاپ',
    slug: 'top',
    description: 'تاپ‌های سبک و آزاد مناسب تمرینات سنگین و هوازی',
    icon: '',
    sortOrder: 60,
    active: true,
  },
  {
    name: 'شلوارک',
    slug: 'shorts',
    description: 'شلوارک‌های تمرینی سبک با آزادی حرکت بالا',
    icon: '',
    sortOrder: 70,
    active: true,
  },
];

export const OTHER_CATEGORY = {
  id: '__other__',
  name: 'سایر',
  slug: 'other',
  description: 'سایر محصولات، اکسسوری و کالاهای متفرقه',
  icon: '',
  sortOrder: 999,
  active: true,
  isOther: true,
  isVirtualDefault: true,
};

const DEFAULT_SLUG_SET = new Set(STARTER_CATEGORIES.map((c) => c.slug.toLowerCase()));

function isLeggingTypo(value) {
  const s = String(value || '').trim().toLowerCase().replace(/[\u200c\s_-]+/g, '');
  return s === 'لک' || s === 'lak' || s === 'lag' || s === 'لگ' || s === 'leggings';
}

function isOtherToken(value) {
  const s = String(value || '').trim().toLowerCase().replace(/[\u200c\s_-]+/g, '');
  return s === 'other' || s === '__other__' || s === 'سایر' || s === 'بقیه' || s === 'دیگر';
}

/**
 * Merges Firestore categories with the 7 built-in default sportswear categories
 * (and optional "سایر" / "..." bucket) so the storefront and admin always display
 * the complete category lineup with studio photos even before manual DB seeding.
 */
export function mergeWithDefaultCategories(firestoreCategories = [], { includeOther = true } = {}) {
  const activeDocs = (firestoreCategories || []).filter((c) => c && !c.deleted);
  const bySlug = new Map();
  for (const docItem of activeDocs) {
    const rawSlug = String(docItem.slug || '').trim().toLowerCase();
    if (!rawSlug) continue;
    // Map legacy typo "لک" / "lak" doc into legging slot if no explicit legging doc exists
    const canonicalKey = isLeggingTypo(rawSlug) || isLeggingTypo(docItem.name) ? 'legging' : rawSlug;
    if (!bySlug.has(canonicalKey) || rawSlug === canonicalKey) {
      bySlug.set(canonicalKey, docItem);
    }
  }

  const usedIds = new Set();
  const result = STARTER_CATEGORIES.map((tpl) => {
    const existing = bySlug.get(tpl.slug.toLowerCase());
    if (existing) {
      usedIds.add(existing.id);
      return {
        ...existing,
        // Keep canonical Persian name "لگ" if an old typo doc was literally named "لک"
        name: isLeggingTypo(existing.name) && tpl.slug === 'legging' ? 'لگ' : existing.name,
        isVirtualDefault: false,
      };
    }
    return {
      ...tpl,
      id: `default-${tpl.slug}`,
      isVirtualDefault: true,
    };
  });

  // Append any custom non-default categories created by the admin
  const extras = activeDocs
    .filter((c) => {
      if (usedIds.has(c.id)) return false;
      const slug = String(c.slug || '').trim().toLowerCase();
      if (DEFAULT_SLUG_SET.has(slug) || isOtherToken(slug) || isOtherToken(c.name)) return false;
      return true;
    })
    .sort((a, b) => {
      const ao = typeof a.sortOrder === 'number' ? a.sortOrder : 100;
      const bo = typeof b.sortOrder === 'number' ? b.sortOrder : 100;
      if (ao !== bo) return ao - bo;
      return String(a.name || '').localeCompare(String(b.name || ''), 'fa');
    });

  result.push(...extras);

  if (includeOther) {
    const existingOther = bySlug.get('other');
    if (existingOther) {
      result.push({ ...existingOther, isOther: true, isVirtualDefault: false });
    } else {
      result.push(OTHER_CATEGORY);
    }
  }

  return result;
}

function transliterateToSlugChars(input) {
  let text = toAsciiDigits(String(input || '').trim());
  for (const [pattern, replacement] of PERSIAN_SLUG_GLOSSARY) {
    text = text.replace(pattern, ` ${replacement} `);
  }
  return Array.from(text)
    .map((ch) => (ch in PERSIAN_TO_LATIN ? PERSIAN_TO_LATIN[ch] : ch))
    .join('');
}

/**
 * Normalizes any Persian/English category name or slug into a valid Firestore-safe slug.
 */
export function slugifyCategory(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const transliterated = transliterateToSlugChars(raw);
  return transliterated
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/**
 * Live-typing sanitizer for the slug input field: preserves trailing '-' while typing
 * multi-word slugs like "sports-bra" so users are not blocked from pressing hyphen.
 */
export function sanitizeSlugDraft(input) {
  const raw = toAsciiDigits(String(input || ''));
  const mapped = Array.from(raw)
    .map((ch) => (ch in PERSIAN_TO_LATIN ? PERSIAN_TO_LATIN[ch] : ch))
    .join('');
  return mapped
    .toLowerCase()
    .replace(/[^a-z0-9\s-]+/g, '')
    .replace(/[\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 80);
}

function normalizeSortOrder(value, fallback = 100) {
  if (value === '' || value === null || value === undefined) return fallback;
  const ascii = toAsciiDigits(String(value)).trim();
  if (!ascii) return fallback;
  const num = Number(ascii);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(9999, Math.floor(num)));
}

function safeImageUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('data:')) {
    throw new Error('ذخیره تصویر Base64 در دیتابیس مجاز نیست. لطفاً تصویر را از طریق Cloudinary بارگذاری کنید.');
  }
  if (!/^https?:\/\//i.test(s)) {
    throw new Error('آدرس تصویر باید با https:// یا http:// شروع شود.');
  }
  if (s.length > 500) {
    throw new Error('آدرس تصویر بیش از ۵۰۰ کاراکتر است.');
  }
  return s;
}

function fromFirestore(snap) {
  const d = snap.data() || {};
  const hasOrder = typeof d.sortOrder === 'number' && Number.isFinite(d.sortOrder);
  return {
    id: snap.id,
    name: d.name || '',
    slug: d.slug || '',
    description: d.description || '',
    image: d.image || '',
    imagePublicId: d.imagePublicId || '',
    icon: d.icon || '',
    sortOrder: hasOrder ? d.sortOrder : 100,
    active: d.active !== false,
    deleted: Boolean(d.deleted),
    deletedAt: d.deletedAt?.toDate ? d.deletedAt.toDate().toISOString() : null,
    createdAt: d.createdAt?.toDate ? d.createdAt.toDate().toISOString() : null,
    updatedAt: d.updatedAt?.toDate ? d.updatedAt.toDate().toISOString() : null,
  };
}

export function sortCategories(list) {
  return [...(list || [])].sort((a, b) => {
    const ao = typeof a.sortOrder === 'number' ? a.sortOrder : 100;
    const bo = typeof b.sortOrder === 'number' ? b.sortOrder : 100;
    if (ao !== bo) return ao - bo;
    return String(a.name || '').localeCompare(String(b.name || ''), 'fa');
  });
}

/**
 * Matches a product's categoryId/category against a target category object or slug/id string,
 * handling slug-based, legacy doc-ID, built-in defaults, typo "لک", and the "other" (...) bucket.
 */
export function matchProductCategory(product, target, categories = []) {
  if (!product || !target) return false;
  const prodCatRaw = String(product.categoryId || product.category || '').trim();
  const prodCat = prodCatRaw.toLowerCase();
  const targetSlugRaw = typeof target === 'object' ? String(target.slug || target.id || '') : String(target || '');
  const key = targetSlugRaw.trim().toLowerCase();
  if (!key) return false;

  const merged = mergeWithDefaultCategories(categories, { includeOther: false });

  // "other" ("...") bucket: explicit "other", uncategorized, or unmatched category
  if (isOtherToken(key) || (typeof target === 'object' && target.isOther)) {
    if (!prodCat || isOtherToken(prodCat)) return true;
    if (isLeggingTypo(prodCat)) return false;
    const matchedKnown = merged.some(
      (c) =>
        String(c.slug || '').trim().toLowerCase() === prodCat ||
        String(c.id || '').trim().toLowerCase() === prodCat
    );
    return !matchedKnown;
  }

  if (!prodCat) return false;

  // Handle legacy typo "لک" / "lak" seamlessly under "legging"
  if (key === 'legging' && isLeggingTypo(prodCat)) return true;

  if (typeof target === 'object') {
    const slug = String(target.slug || '').trim().toLowerCase();
    const id = String(target.id || '').trim().toLowerCase();
    if (slug && prodCat === slug) return true;
    if (id && prodCat === id) return true;
    if (slug === 'legging' && isLeggingTypo(prodCat)) return true;
    const matchInMerged = merged.find((c) => String(c.slug || '').toLowerCase() === slug);
    if (matchInMerged?.id && String(matchInMerged.id).toLowerCase() === prodCat) return true;
    return false;
  }

  if (prodCat === key) return true;

  const matchedCat = merged.find(
    (c) =>
      String(c.slug || '').trim().toLowerCase() === key ||
      String(c.id || '').trim().toLowerCase() === key
  );
  if (!matchedCat) return false;
  const slug = String(matchedCat.slug || '').trim().toLowerCase();
  const id = String(matchedCat.id || '').trim().toLowerCase();
  return Boolean(
    (slug && prodCat === slug) ||
    (id && prodCat === id) ||
    (slug === 'legging' && isLeggingTypo(prodCat))
  );
}

/**
 * Resolves a product's assigned category object from Firestore categories merged with defaults.
 */
export function findCategoryForProduct(product, categories = []) {
  const prodCat = String(product?.categoryId || product?.category || '').trim().toLowerCase();
  if (!prodCat) return null;
  const merged = mergeWithDefaultCategories(categories, { includeOther: true });
  if (isOtherToken(prodCat)) {
    return merged.find((c) => c.slug === 'other' || c.isOther) || OTHER_CATEGORY;
  }
  if (isLeggingTypo(prodCat)) {
    return merged.find((c) => c.slug === 'legging') || null;
  }
  return (
    merged.find(
      (c) =>
        String(c.slug || '').trim().toLowerCase() === prodCat ||
        String(c.id || '').trim().toLowerCase() === prodCat
    ) || null
  );
}

/**
 * Returns active, non-deleted categories for public storefront (Home & Products).
 */
export async function getActiveCategories() {
  try {
    const q = query(
      collection(db, COLLECTION),
      where('active', '==', true),
      limit(100)
    );
    const snap = await getDocs(q);
    return sortCategories(
      snap.docs
        .map(fromFirestore)
        .filter((c) => c.active && !c.deleted)
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, COLLECTION);
  }
}

/**
 * Returns categories for admin panel management.
 */
export async function getAllCategoriesAdmin({ includeDeleted = false } = {}) {
  try {
    const q = query(collection(db, COLLECTION), limit(100));
    const snap = await getDocs(q);
    return sortCategories(
      snap.docs
        .map(fromFirestore)
        .filter((c) => (includeDeleted ? true : !c.deleted))
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, COLLECTION);
  }
}

async function assertUniqueSlug(slug, excludeId = null) {
  const all = await getAllCategoriesAdmin({ includeDeleted: true });
  const conflict = all.find(
    (c) =>
      String(c.slug || '').toLowerCase() === String(slug || '').toLowerCase() &&
      c.id !== excludeId &&
      !c.deleted
  );
  if (conflict) {
    throw new Error(`شناسه (slug) «${slug}» قبلاً برای دسته «${conflict.name}» استفاده شده است.`);
  }
}

function buildCategoryData(input) {
  const name = String(input?.name || '').trim().slice(0, 100);
  const slug = slugifyCategory(input?.slug || name);
  if (!name) {
    throw new Error('نام دسته‌بندی الزامی است.');
  }
  if (!slug || !SLUG_RE.test(slug)) {
    throw new Error('شناسه (slug) معتبر نیست؛ فقط حروف کوچک انگلیسی، اعداد و خط تیره مجاز است.');
  }
  const active = input?.active !== false;
  return {
    name,
    slug,
    description: String(input?.description || '').trim().slice(0, 500),
    image: safeImageUrl(input?.image),
    imagePublicId: String(input?.imagePublicId || '').trim().slice(0, 200),
    icon: Array.from(String(input?.icon || '').trim()).slice(0, 8).join('').slice(0, 16),
    sortOrder: normalizeSortOrder(input?.sortOrder, 100),
    active,
    deleted: false,
  };
}

/**
 * When an admin changes a category's slug, keep all products assigned to that category
 * synchronized so they do not become orphaned on storefront filters.
 */
async function syncProductsCategorySlug(categoryId, oldSlug, newSlug) {
  if (!newSlug || (!oldSlug && !categoryId)) return 0;
  const targets = new Set(
    [oldSlug, categoryId].map((v) => String(v || '').trim()).filter((v) => v && v !== newSlug)
  );
  if (targets.size === 0) return 0;

  let migrated = 0;
  const seen = new Set();
  for (const targetVal of targets) {
    const q = query(
      collection(db, PRODUCTS_COLLECTION),
      where('categoryId', '==', targetVal),
      limit(200)
    );
    const snap = await getDocs(q);
    for (const prodDoc of snap.docs) {
      if (seen.has(prodDoc.id)) continue;
      seen.add(prodDoc.id);
      await updateDoc(doc(db, PRODUCTS_COLLECTION, prodDoc.id), {
        categoryId: newSlug,
        updatedAt: serverTimestamp(),
      });
      migrated += 1;
    }
  }
  return migrated;
}

export async function createCategory(input) {
  const data = buildCategoryData(input);
  await assertUniqueSlug(data.slug);
  try {
    const docRef = await addDoc(collection(db, COLLECTION), {
      ...data,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const created = await getDoc(docRef);
    return fromFirestore(created);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, COLLECTION);
  }
}

export async function updateCategory(id, input) {
  if (!id) throw new Error('شناسه دسته‌بندی نامعتبر است.');
  const data = buildCategoryData(input);
  await assertUniqueSlug(data.slug, id);
  const path = `${COLLECTION}/${id}`;
  try {
    const ref = doc(db, COLLECTION, id);
    const prevSnap = await getDoc(ref);
    const prevSlug = prevSnap.exists() ? String(prevSnap.data()?.slug || '').trim() : '';

    await updateDoc(ref, {
      ...data,
      deletedAt: deleteField(),
      updatedAt: serverTimestamp(),
    });

    let migratedProductsCount = 0;
    if (prevSlug && prevSlug !== data.slug) {
      migratedProductsCount = await syncProductsCategorySlug(id, prevSlug, data.slug);
    }

    const updated = await getDoc(ref);
    return {
      ...fromFirestore(updated),
      migratedProductsCount,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function setCategoryActive(id, active) {
  if (!id) throw new Error('شناسه دسته‌بندی نامعتبر است.');
  const path = `${COLLECTION}/${id}`;
  try {
    await updateDoc(doc(db, COLLECTION, id), {
      active: Boolean(active),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Soft-deletes a category (sets deleted: true, active: false, deletedAt: serverTimestamp()).
 */
export async function softDeleteCategory(id) {
  if (!id) throw new Error('شناسه دسته‌بندی نامعتبر است.');
  const path = `${COLLECTION}/${id}`;
  try {
    await updateDoc(doc(db, COLLECTION, id), {
      active: false,
      deleted: true,
      deletedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function restoreCategory(id) {
  if (!id) throw new Error('شناسه دسته‌بندی نامعتبر است.');
  const path = `${COLLECTION}/${id}`;
  try {
    const ref = doc(db, COLLECTION, id);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      throw new Error('دسته‌بندی موردنظر یافت نشد.');
    }
    const existing = fromFirestore(snap);
    await assertUniqueSlug(existing.slug, id);
    await updateDoc(ref, {
      deleted: false,
      deletedAt: deleteField(),
      active: true,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('شناسه (slug)')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Permanently deletes an already archived (soft-deleted) category when no products reference it.
 */
export async function permanentDeleteCategory(id) {
  if (!id) throw new Error('شناسه دسته‌بندی نامعتبر است.');
  const path = `${COLLECTION}/${id}`;
  const ref = doc(db, COLLECTION, id);
  const snap = await getDoc(ref);
  if (!snap.exists()) return;
  const cat = fromFirestore(snap);
  if (!cat.deleted) {
    throw new Error('ابتدا دسته را به صورت امن آرشیو (حذف امن) کنید.');
  }
  const prodCheck = await getDocs(
    query(collection(db, PRODUCTS_COLLECTION), where('categoryId', '==', cat.slug), limit(1))
  );
  if (!prodCheck.empty) {
    throw new Error('این دسته هنوز به یک یا چند محصول متصل است. ابتدا دسته‌بندی آن محصولات را تغییر دهید.');
  }
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/**
 * Explicit admin-triggered action to add missing standard sportswear categories.
 * Never called automatically on mount; skips any slug that already exists.
 */
export async function seedStarterCategories() {
  const existing = await getAllCategoriesAdmin({ includeDeleted: true });
  const existingSlugs = new Set(existing.filter((c) => !c.deleted).map((c) => c.slug.toLowerCase()));

  let createdCount = 0;
  let skippedCount = 0;

  for (const tpl of STARTER_CATEGORIES) {
    if (existingSlugs.has(tpl.slug.toLowerCase())) {
      skippedCount += 1;
      continue;
    }
    await createCategory(tpl);
    existingSlugs.add(tpl.slug.toLowerCase());
    createdCount += 1;
  }

  return { createdCount, skippedCount };
}

export const categoriesService = {
  STARTER_CATEGORIES,
  OTHER_CATEGORY,
  mergeWithDefaultCategories,
  slugifyCategory,
  sanitizeSlugDraft,
  sortCategories,
  matchProductCategory,
  findCategoryForProduct,
  getActiveCategories,
  getAllCategoriesAdmin,
  createCategory,
  updateCategory,
  setCategoryActive,
  softDeleteCategory,
  restoreCategory,
  permanentDeleteCategory,
  seedStarterCategories,
  // Quick alias for convenience
  seedDefaults: seedStarterCategories,
};
