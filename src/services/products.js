import {
  collection,
  doc,
  getDoc,
  getDocs,
  addDoc,
  updateDoc,
  writeBatch,
  query,
  where,
  limit,
  serverTimestamp,
  deleteField,
} from 'firebase/firestore';
import { db, OperationType, handleFirestoreError } from '@/lib/firebase';
import {
  parseSizeChart,
  normalizeVariants,
  totalStock,
  isSizeAvailable,
  isColorAvailable,
} from '@/lib/sizeEngine';
import { parseTomanOrThrow } from '@/lib/currency';
import { getAdminCsrfHeaders, notifyAdminSessionExpired } from '@/services/adminAuth';

const COLLECTION = 'products';
const ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const CODE_RE = /^[a-zA-Z0-9_-]{1,64}$/;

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

function normalizeImageAssets(imageAssets, fallbackImages) {
  const rawList = Array.isArray(imageAssets) && imageAssets.length > 0
    ? imageAssets
    : (Array.isArray(fallbackImages) ? fallbackImages : []).map((url, idx) => ({
        url,
        publicId: '',
        isPrimary: idx === 0,
      }));

  const cleaned = [];
  const seenUrls = new Set();
  for (const item of rawList) {
    if (!item) continue;
    const rawUrl = typeof item === 'string' ? item : item.url;
    const url = safeImageUrl(rawUrl);
    if (!url || seenUrls.has(url)) continue;
    seenUrls.add(url);
    cleaned.push({
      url,
      publicId: String((typeof item === 'object' ? item.publicId : '') || '').trim().slice(0, 200),
      isPrimary: Boolean(typeof item === 'object' ? item.isPrimary : false),
    });
    if (cleaned.length >= 12) break;
  }

  if (cleaned.length > 0) {
    let primaryIdx = cleaned.findIndex((a) => a.isPrimary);
    if (primaryIdx === -1) primaryIdx = 0;
    const ordered = [
      { ...cleaned[primaryIdx], isPrimary: true },
      ...cleaned.filter((_, idx) => idx !== primaryIdx).map((a) => ({ ...a, isPrimary: false })),
    ];
    return {
      imageAssets: ordered,
      images: ordered.map((a) => a.url),
    };
  }

  return { imageAssets: [], images: [] };
}

function toTimestampMs(val) {
  if (!val) return 0;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  const ms = Date.parse(String(val));
  return Number.isFinite(ms) ? ms : 0;
}

function effectivePrice(p) {
  const sale = Number(p.salePrice ?? p.sale_price);
  if (Number.isFinite(sale) && sale > 0 && sale < Number(p.price || 0)) {
    return sale;
  }
  return Number(p.price || 0);
}

/**
 * Maps a Firestore DocumentSnapshot into a normalized product model
 * supporting both camelCase (Firestore) and snake_case (legacy UI) fields.
 */
function fromFirestore(snap) {
  const d = snap.data() || {};
  const createdDate = d.createdAt?.toDate ? d.createdAt.toDate().toISOString() : null;
  const updatedDate = d.updatedAt?.toDate ? d.updatedAt.toDate().toISOString() : null;
  const deletedAt = d.deletedAt?.toDate ? d.deletedAt.toDate().toISOString() : null;

  const imageAssets = Array.isArray(d.imageAssets) && d.imageAssets.length > 0
    ? d.imageAssets.map((a, idx) => ({
        url: a?.url || '',
        publicId: a?.publicId || '',
        isPrimary: idx === 0 ? true : Boolean(a?.isPrimary),
      })).filter((a) => a.url)
    : (Array.isArray(d.images) ? d.images : []).map((url, idx) => ({
        url,
        publicId: '',
        isPrimary: idx === 0,
      })).filter((a) => a.url);

  const images = imageAssets.length > 0
    ? imageAssets.map((a) => a.url)
    : (Array.isArray(d.images) ? d.images : []);

  const variants = Array.isArray(d.variants) ? d.variants : [];
  const sizesFromVariants = [...new Set(variants.map((v) => v.size).filter(Boolean))];
  const colorsFromVariants = [...new Set(variants.map((v) => v.color).filter(Boolean))];

  const sizes = Array.isArray(d.sizes) && d.sizes.length ? d.sizes : sizesFromVariants;
  const colors = Array.isArray(d.colors) && d.colors.length ? d.colors : colorsFromVariants;

  const parsedChart = parseSizeChart(d.sizeChart);
  const price = Number(d.price ?? 0) || 0;
  const salePrice = d.salePrice != null && Number(d.salePrice) > 0 ? Number(d.salePrice) : null;

  const model = {
    id: snap.id,
    name: d.name || '',
    code: d.code || '',
    price,
    salePrice,
    sale_price: salePrice,
    shortDescription: d.shortDescription || '',
    short_description: d.shortDescription || '',
    description: d.description || '',
    images,
    imageAssets,
    categoryId: d.categoryId || '',
    category: d.categoryId || '',
    fabric: d.fabric || '',
    features: Array.isArray(d.features) ? d.features : [],
    colors,
    sizes,
    variants,
    stock: Number(d.stock ?? 0) || 0,
    sizeStockEnabled: Boolean(d.sizeStockEnabled),
    size_stock_enabled: Boolean(d.sizeStockEnabled),
    sizeChart: parsedChart,
    size_chart: parsedChart,
    active: d.active !== false,
    deleted: Boolean(d.deleted),
    deletedAt,
    isNew: Boolean(d.isNew),
    is_new: Boolean(d.isNew),
    isBestseller: Boolean(d.isBestseller),
    is_bestseller: Boolean(d.isBestseller),
    createdAt: createdDate,
    created_date: createdDate,
    updatedAt: updatedDate,
    updated_date: updatedDate,
  };

  // Sync stock readout with variants / size chart
  model.totalStock = totalStock(model);
  return model;
}

function applyClientFiltersAndSort(products, options = {}) {
  const {
    category = '',
    search = '',
    size = '',
    color = '',
    minPrice = null,
    maxPrice = null,
    onlyAvailable = false,
    sort = '-created_date',
  } = options;

  const term = String(search || '').trim().toLowerCase();
  const min = minPrice !== '' && minPrice != null ? Number(minPrice) : null;
  const max = maxPrice !== '' && maxPrice != null ? Number(maxPrice) : null;

  let list = products.filter((p) => {
    if (category) {
      const catNorm = String(category).trim().toLowerCase();
      const pCat = String(p.categoryId || p.category || '').trim().toLowerCase();
      if (pCat !== catNorm) return false;
    }
    if (onlyAvailable && totalStock(p) <= 0) return false;
    if (term) {
      const hay = `${p.name} ${p.code} ${p.shortDescription} ${p.fabric} ${(p.colors || []).join(' ')}`.toLowerCase();
      if (!hay.includes(term)) return false;
    }
    if (size) {
      const hasSize = (p.sizes || []).includes(size);
      if (!hasSize) return false;
      if (onlyAvailable && !isSizeAvailable(p, size, color || null)) return false;
    }
    if (color) {
      const hasColor = (p.colors || []).includes(color);
      if (!hasColor) return false;
      if (onlyAvailable && !isColorAvailable(p, color, size || null)) return false;
    }
    const price = effectivePrice(p);
    if (min != null && Number.isFinite(min) && price < min) return false;
    if (max != null && Number.isFinite(max) && price > max) return false;
    return true;
  });

  if (sort === 'price') {
    list = [...list].sort((a, b) => effectivePrice(a) - effectivePrice(b));
  } else if (sort === '-price') {
    list = [...list].sort((a, b) => effectivePrice(b) - effectivePrice(a));
  } else if (sort === 'bestseller') {
    list = [...list].sort(
      (a, b) => Number(b.isBestseller) - Number(a.isBestseller) || toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt)
    );
  } else {
    list = [...list].sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));
  }

  return list;
}

/**
 * Fetches active, non-deleted products from Firestore for public storefront.
 */
export async function getActiveProducts(options = {}) {
  const maxFetch = Math.min(200, Math.max(1, Number(options.limit) || 100));
  try {
    const q = query(
      collection(db, COLLECTION),
      where('active', '==', true),
      limit(maxFetch)
    );
    const snap = await getDocs(q);
    const active = snap.docs
      .map(fromFirestore)
      .filter((p) => p.active && !p.deleted);
    return applyClientFiltersAndSort(active, options);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, COLLECTION);
  }
}

export async function getNewProducts(limitCount = 4) {
  const all = await getActiveProducts({ sort: '-created_date', limit: 100 });
  return all.filter((p) => p.isNew).slice(0, limitCount);
}

export async function getBestsellerProducts(limitCount = 4) {
  const all = await getActiveProducts({ sort: '-created_date', limit: 100 });
  return all.filter((p) => p.isBestseller).slice(0, limitCount);
}

/**
 * Reads live atomic variant stock docs from /products/{productId}/variants.
 */
export async function getProductLiveVariants(
  productId,
  { includeInactive = false, throwOnError = false } = {}
) {
  if (!productId || !ID_RE.test(String(productId))) {
    if (throwOnError) {
      throw Object.assign(new Error('شناسه محصول برای خواندن تنوع‌ها نامعتبر است.'), {
        status: 400,
        code: 'invalid_product_id',
      });
    }
    return [];
  }
  try {
    const colRef = collection(db, COLLECTION, String(productId), 'variants');
    const q = includeInactive ? query(colRef, limit(100)) : query(colRef, where('active', '==', true), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data() || {};
      return {
        variantId: data.variantId || d.id,
        size: String(data.size || ''),
        color: String(data.color || ''),
        sku: String(data.sku || d.id),
        stock: Math.max(0, Math.floor(Number(data.stock ?? 0) || 0)),
        active: data.active !== false,
      };
    });
  } catch (error) {
    const errCode = String(error?.code || 'unknown');
    if (errCode === 'permission-denied') {
      console.warn(`[products] Live variants permission-denied (403) for ${productId} (includeInactive=${includeInactive})`);
      if (throwOnError) {
        throw Object.assign(
          new Error('دسترسی خواندن تنوع‌های محصول در Firestore رد شد (403 PERMISSION_DENIED). لطفاً وضعیت ورود مدیر را بررسی کنید.'),
          { status: 403, code: 'permission-denied' }
        );
      }
      return [];
    }
    if (errCode === 'not-found') {
      console.warn(`[products] Live variants not-found (404) for ${productId}`);
      if (throwOnError) {
        throw Object.assign(
          new Error('مسیر تنوع‌های این محصول در دیتابیس یافت نشد (404 NOT_FOUND).'),
          { status: 404, code: 'not-found' }
        );
      }
      return [];
    }
    console.warn(`[products] Live variants fetch failed for ${productId}:`, errCode, error?.message || error);
    if (throwOnError) {
      throw Object.assign(
        new Error('خواندن تنوع‌های واقعی محصول از دیتابیس ناموفق بود. لطفاً اتصال اینترنت و Firestore را بررسی کنید.'),
        { status: 502, code: errCode }
      );
    }
    return [];
  }
}

function mergeLiveVariantsIntoProduct(product, liveVariants) {
  if (!product || !Array.isArray(liveVariants) || liveVariants.length === 0) return product;
  const liveById = new Map(liveVariants.map((v) => [v.variantId, v]));

  // If product had embedded variants, overlay live subcollection stocks onto them
  if (Array.isArray(product.variants) && product.variants.length > 0) {
    const mergedVariants = product.variants.map((v) => {
      const live = liveById.get(v.variantId);
      if (!live) return v;
      return { ...v, stock: live.stock, active: live.active };
    });
    const next = {
      ...product,
      variants: mergedVariants,
      stock: mergedVariants.reduce((s, v) => s + (v.active !== false ? v.stock : 0), 0),
    };
    next.totalStock = totalStock(next);
    return next;
  }

  // Fallback for single DEFAULT variant products
  const def = liveById.get('DEFAULT') || liveVariants[0];
  if (def) {
    const next = {
      ...product,
      stock: def.stock,
      defaultVariantId: def.variantId,
    };
    next.totalStock = def.stock;
    return next;
  }
  return product;
}

/**
 * Synchronizes /products/{productId}/variants/{variantId} subcollection documents
 * so every active product has atomic, transaction-ready variant inventory docs.
 */
export async function syncProductVariantsSubcollection(productId, productPayload) {
  if (!productId || !ID_RE.test(String(productId))) return;
  const colRef = collection(db, COLLECTION, String(productId), 'variants');
  const existingSnap = await getDocs(colRef);
  const existingIds = new Set(existingSnap.docs.map((d) => d.id));

  const embedded = Array.isArray(productPayload.variants) ? productPayload.variants : [];
  const desired = embedded.length > 0
    ? embedded.map((v) => ({
        variantId: String(v.variantId || '').replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128) || 'DEFAULT',
        size: String(v.size || 'تک‌سایز').trim().slice(0, 32) || 'تک‌سایز',
        color: String(v.color || '').trim().slice(0, 64),
        sku: String(v.sku || productPayload.code || 'SKU').trim().slice(0, 96),
        stock: Math.max(0, Math.floor(Number(v.stock ?? 0) || 0)),
        active: v.active !== false,
      }))
    : [
        {
          variantId: 'DEFAULT',
          size: 'تک‌سایز',
          color: '',
          sku: String(productPayload.code || 'SKU').trim().slice(0, 96),
          stock: Math.max(0, Math.floor(Number(productPayload.stock ?? 0) || 0)),
          active: productPayload.active !== false,
        },
      ];

  const desiredIds = new Set();
  const batch = writeBatch(db);
  for (const v of desired) {
    desiredIds.add(v.variantId);
    const vRef = doc(db, COLLECTION, String(productId), 'variants', v.variantId);
    batch.set(vRef, {
      productId: String(productId),
      variantId: v.variantId,
      size: v.size,
      color: v.color,
      sku: v.sku,
      stock: v.stock,
      active: v.active,
      updatedAt: serverTimestamp(),
    });
  }
  for (const oldId of existingIds) {
    if (!desiredIds.has(oldId)) {
      batch.delete(doc(db, COLLECTION, String(productId), 'variants', oldId));
    }
  }
  await batch.commit();
}

/**
 * Fetches a single product by ID, overlaying live variant stocks from /variants subcollection.
 * Returns null if the document does not exist or is unavailable to the current user.
 */
export async function getProductById(id, { allowInactive = false } = {}) {
  if (!id || !ID_RE.test(String(id))) return null;
  const path = `${COLLECTION}/${id}`;
  try {
    const snap = await getDoc(doc(db, COLLECTION, String(id)));
    if (!snap.exists()) return null;
    const p = fromFirestore(snap);
    if (!allowInactive && (!p.active || p.deleted)) return null;
    const liveVariants = await getProductLiveVariants(id, { includeInactive: allowInactive });
    return mergeLiveVariantsIntoProduct(p, liveVariants);
  } catch (error) {
    if (error?.code === 'permission-denied') {
      return null;
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

/**
 * Fetches active products matching a list of IDs (used by Wishlist).
 */
export async function getProductsByIds(ids = []) {
  const validIds = [...new Set((ids || []).map(String).filter((id) => ID_RE.test(id)))];
  if (!validIds.length) return [];
  const results = await Promise.all(
    validIds.map((id) => getProductById(id).catch(() => null))
  );
  return results.filter(Boolean);
}

export async function getRelatedProducts(product, limitCount = 4) {
  if (!product?.categoryId && !product?.category) return [];
  const cat = product.categoryId || product.category;
  const all = await getActiveProducts({ category: cat, limit: 24 });
  return all.filter((p) => p.id !== product.id).slice(0, limitCount);
}

/**
 * Fetches all products for Admin panel (requires authenticated verified admin).
 */
export async function getAllProductsAdmin({ includeDeleted = false } = {}) {
  try {
    const q = query(collection(db, COLLECTION), limit(200));
    const snap = await getDocs(q);
    const list = snap.docs
      .map(fromFirestore)
      .filter((p) => (includeDeleted ? true : !p.deleted))
      .sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));

    // Overlay authoritative live subcollection stocks so admin sees real decrements after orders
    const enriched = await Promise.all(
      list.map(async (p) => {
        const live = await getProductLiveVariants(p.id, { includeInactive: true });
        return mergeLiveVariantsIntoProduct(p, live);
      })
    );
    return enriched;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, COLLECTION);
  }
}

async function assertUniqueProductCode(code, excludeId = null) {
  const all = await getAllProductsAdmin({ includeDeleted: true });
  const upper = code.toUpperCase();
  const conflict = all.find(
    (p) => !p.deleted && p.id !== excludeId && String(p.code || '').toUpperCase() === upper
  );
  if (conflict) {
    throw new Error(`کد محصول (SKU) «${code}» قبلاً برای محصول «${conflict.name}» ثبت شده است.`);
  }
}

function buildProductWritePayload(input, { isUpdate = false } = {}) {
  const name = String(input?.name || '').trim().slice(0, 160);
  const code = String(input?.code || '').trim().toUpperCase().slice(0, 64);
  if (!name) {
    throw new Error('نام محصول الزامی است.');
  }
  if (!code || !CODE_RE.test(code)) {
    throw new Error('کد محصول (SKU) الزامی است و فقط می‌تواند شامل حروف انگلیسی، اعداد، خط تیره و زیرخط باشد.');
  }

  const price = parseTomanOrThrow(input?.price, {
    allowEmpty: false,
    allowZero: true,
    fieldLabel: 'قیمت اصلی محصول',
  });

  const rawSale = input?.salePrice ?? input?.sale_price;
  const parsedSale = parseTomanOrThrow(rawSale, {
    allowEmpty: true,
    allowZero: true,
    fieldLabel: 'قیمت تخفیفی محصول',
  });
  const hasSale = parsedSale != null && parsedSale > 0;
  const salePrice = hasSale ? parsedSale : null;
  if (hasSale && salePrice >= price && price > 0) {
    throw new Error('قیمت تخفیفی باید کمتر از قیمت اصلی محصول باشد.');
  }

  const { imageAssets, images } = normalizeImageAssets(input?.imageAssets, input?.images);

  const sizes = [...new Set(
    (Array.isArray(input?.sizes) ? input.sizes : String(input?.sizes || '').split(/\s+/))
      .map((s) => String(s || '').trim())
      .filter(Boolean)
  )].slice(0, 20);

  const colors = [...new Set(
    (Array.isArray(input?.colors) ? input.colors : String(input?.colors || '').split(/[,،]/))
      .map((c) => String(c || '').trim())
      .filter(Boolean)
  )].slice(0, 20);

  const features = (
    Array.isArray(input?.features) ? input.features : String(input?.features || '').split('\n')
  )
    .map((f) => String(f || '').trim())
    .filter(Boolean)
    .slice(0, 20);

  const variants = normalizeVariants(input?.variants, code);

  // Verify unique variant SKUs inside product
  const variantSkus = new Set();
  for (const v of variants) {
    const key = v.sku.toUpperCase();
    if (variantSkus.has(key)) {
      throw new Error(`کد SKU تکراری در تنوع‌ها: ${v.sku}`);
    }
    variantSkus.add(key);
  }

  const parsedChart = parseSizeChart(input?.sizeChart ?? input?.size_chart);
  const categoryId = String(input?.categoryId ?? input?.category ?? '').trim().slice(0, 128);
  if (categoryId && !/^[a-zA-Z0-9_-]*$/.test(categoryId)) {
    throw new Error('شناسه دسته‌بندی نامعتبر است.');
  }

  // Compute synced total stock
  let stock = Math.max(0, Math.floor(Number(input?.stock ?? 0) || 0));
  if (variants.length > 0) {
    stock = variants.reduce((sum, v) => sum + (v.active !== false ? v.stock : 0), 0);
  } else if ((input?.sizeStockEnabled || input?.size_stock_enabled) && parsedChart) {
    stock = parsedChart.rows.reduce((sum, r) => sum + Math.max(0, Number(r.stock ?? 0) || 0), 0);
  }

  const payload = {
    name,
    code,
    price: Math.floor(price),
    shortDescription: String(input?.shortDescription ?? input?.short_description ?? '').trim().slice(0, 400),
    description: String(input?.description || '').trim().slice(0, 4000),
    images,
    imageAssets,
    categoryId,
    fabric: String(input?.fabric || '').trim().slice(0, 300),
    features,
    colors,
    sizes,
    variants,
    stock,
    sizeStockEnabled: variants.length > 0 ? true : Boolean(input?.sizeStockEnabled ?? input?.size_stock_enabled),
    active: input?.active !== false,
    deleted: false,
    isNew: Boolean(input?.isNew ?? input?.is_new),
    isBestseller: Boolean(input?.isBestseller ?? input?.is_bestseller),
    updatedAt: serverTimestamp(),
  };

  if (salePrice != null) {
    payload.salePrice = Math.floor(salePrice);
  } else if (isUpdate) {
    payload.salePrice = deleteField();
  }

  if (parsedChart) {
    payload.sizeChart = {
      measure_type: parsedChart.measure_type,
      fields: parsedChart.fields,
      rows: parsedChart.rows,
    };
  } else if (isUpdate) {
    payload.sizeChart = deleteField();
  }

  if (!isUpdate) {
    payload.createdAt = serverTimestamp();
  }

  return payload;
}

export async function createProduct(input) {
  const payload = buildProductWritePayload(input, { isUpdate: false });
  await assertUniqueProductCode(payload.code);
  try {
    const docRef = await addDoc(collection(db, COLLECTION), payload);
    await syncProductVariantsSubcollection(docRef.id, payload);
    const created = await getDoc(docRef);
    return fromFirestore(created);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, COLLECTION);
  }
}

export async function updateProduct(id, input) {
  if (!id || !ID_RE.test(String(id))) {
    throw new Error('شناسه محصول نامعتبر است.');
  }
  const payload = buildProductWritePayload(input, { isUpdate: true });
  await assertUniqueProductCode(payload.code, id);
  const path = `${COLLECTION}/${id}`;
  try {
    const ref = doc(db, COLLECTION, String(id));
    await updateDoc(ref, payload);
    await syncProductVariantsSubcollection(String(id), payload);
    const updated = await getDoc(ref);
    return fromFirestore(updated);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function setProductActive(id, active) {
  if (!id || !ID_RE.test(String(id))) {
    throw new Error('شناسه محصول نامعتبر است.');
  }
  const path = `${COLLECTION}/${id}`;
  try {
    await updateDoc(doc(db, COLLECTION, String(id)), {
      active: Boolean(active),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Soft-deletes a product (sets deleted: true, active: false, deletedAt: serverTimestamp()).
 */
export async function softDeleteProduct(id) {
  if (!id || !ID_RE.test(String(id))) {
    throw new Error('شناسه محصول نامعتبر است.');
  }
  const path = `${COLLECTION}/${id}`;
  try {
    await updateDoc(doc(db, COLLECTION, String(id)), {
      active: false,
      deleted: true,
      deletedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function restoreProduct(id) {
  if (!id || !ID_RE.test(String(id))) {
    throw new Error('شناسه محصول نامعتبر است.');
  }
  const path = `${COLLECTION}/${id}`;
  try {
    await updateDoc(doc(db, COLLECTION, String(id)), {
      deleted: false,
      deletedAt: deleteField(),
      active: false,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Server-authoritative product deletion:
 * - Checks orderItems for historical orders.
 * - If referenced in orders: safely archives (soft-delete) and deactivates variants.
 * - If not referenced: hard-deletes variants subcollection, product doc, and Cloudinary media.
 */
export async function deleteProduct(id) {
  if (!id || !ID_RE.test(String(id))) {
    throw new Error('شناسه محصول نامعتبر است.');
  }
  const res = await fetch(`/api/admin/products/${encodeURIComponent(String(id))}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: getAdminCsrfHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    const msg = data.message || 'نشست مدیریت منقضی شده است. لطفاً دوباره وارد شوید.';
    notifyAdminSessionExpired(msg);
    throw new Error(msg);
  }
  if (!res.ok || !data.ok) {
    const err = Object.assign(
      new Error(
        data.message ||
          (res.status === 403
            ? 'دسترسی لازم برای حذف محصول یا خواندن تنوع‌های آن در Firestore وجود ندارد (403).'
            : res.status === 404
              ? 'محصول مورد نظر یافت نشد یا قبلاً حذف شده است (404).'
              : 'حذف محصول با خطا مواجه شد.')
      ),
      {
        status: res.status,
        code: data.error || `http_${res.status}`,
        traceId: data.traceId || null,
      }
    );
    throw err;
  }
  return data;
}

export async function setProductCategory(id, categoryId) {
  if (!id || !ID_RE.test(String(id))) {
    throw new Error('شناسه محصول نامعتبر است.');
  }
  const cleanCat = String(categoryId || '').trim();
  if (cleanCat && !ID_RE.test(cleanCat)) {
    throw new Error('شناسه دسته‌بندی نامعتبر است.');
  }
  const path = `${COLLECTION}/${id}`;
  try {
    await updateDoc(doc(db, COLLECTION, String(id)), {
      categoryId: cleanCat,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export const productsService = {
  getActiveProducts,
  getNewProducts,
  getBestsellerProducts,
  getProductById,
  getProductLiveVariants,
  syncProductVariantsSubcollection,
  getProductsByIds,
  getRelatedProducts,
  getAllProductsAdmin,
  createProduct,
  updateProduct,
  setProductActive,
  setProductCategory,
  softDeleteProduct,
  restoreProduct,
  deleteProduct,
};
