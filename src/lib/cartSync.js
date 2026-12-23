/**
 * Pure, testable shopping cart validation and live-catalog reconciliation helpers.
 * Ensures zero phantom/unlimited stock when maxStock === 0 and keeps cart synced with Firestore.
 */

export function normalizeMaxStock(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.floor(n));
}

export function resolveAddItemDecision(currentItems, item) {
  const cleanSize = String(item?.size || '').trim();
  if (!cleanSize) {
    return { ok: false, reason: 'missing_size', delta: 0, message: 'لطفاً ابتدا سایز مورد نظر را انتخاب کنید.' };
  }
  if (Array.isArray(item?.availableSizes) && item.availableSizes.length > 0 && cleanSize === 'تک‌سایز') {
    return { ok: false, reason: 'invalid_size', delta: 0, message: 'سایز انتخاب‌شده برای این محصول معتبر نیست.' };
  }
  if (item?.requiresColor && !String(item?.color || '').trim()) {
    return { ok: false, reason: 'missing_color', delta: 0, message: 'لطفاً رنگ مورد نظر را انتخاب کنید.' };
  }

  const maxStock = normalizeMaxStock(item?.maxStock);
  if (maxStock === 0) {
    return { ok: false, reason: 'out_of_stock', delta: 0, maxStock: 0, message: 'موجودی این سایز و رنگ به پایان رسیده است.' };
  }

  const cleanColor = String(item?.color || '').trim();
  const cleanVariantId = String(item?.variantId || '').trim();
  const key = `${item.product_id}|${cleanVariantId}|${cleanSize}|${cleanColor}`;
  const addQty = Math.max(1, Math.floor(Number(item?.qty) || 1));
  const itemToStore = { ...item };
  delete itemToStore.originRect;
  delete itemToStore.availableSizes;
  delete itemToStore.requiresColor;

  const existing = (currentItems || []).find((i) => i.key === key);
  if (existing) {
    const effectiveMax = maxStock !== null ? maxStock : normalizeMaxStock(existing.maxStock);
    if (effectiveMax === 0) {
      return { ok: false, reason: 'out_of_stock', delta: 0, maxStock: 0, message: 'موجودی این ترکیب تمام شده است.' };
    }
    const nextQty = existing.qty + addQty;
    const clamped = effectiveMax !== null ? Math.min(effectiveMax, nextQty) : nextQty;
    const actualDelta = Math.max(0, clamped - existing.qty);
    const nextItems = currentItems.map((i) =>
      i.key === key
        ? {
            ...i,
            ...itemToStore,
            size: cleanSize,
            color: cleanColor,
            variantId: cleanVariantId || i.variantId || '',
            key,
            measurements: itemToStore.measurements || i.measurements || null,
            suggestedSize: itemToStore.suggestedSize || i.suggestedSize || null,
            fit: itemToStore.fit || i.fit || null,
            maxStock: effectiveMax,
            qty: clamped,
          }
        : i
    );
    return {
      ok: true,
      nextItems,
      delta: actualDelta,
      clampedAtMax: actualDelta === 0 && effectiveMax !== null,
      maxStock: effectiveMax,
      key,
      itemToStore,
    };
  }

  const clamped = maxStock !== null ? Math.min(maxStock, addQty) : addQty;
  if (clamped <= 0) {
    return { ok: false, reason: 'out_of_stock', delta: 0, maxStock: 0, message: 'موجودی این ترکیب تمام شده است.' };
  }

  const nextItems = [
    ...(currentItems || []),
    {
      ...itemToStore,
      size: cleanSize,
      color: cleanColor,
      variantId: cleanVariantId,
      key,
      maxStock,
      qty: clamped,
    },
  ];
  return {
    ok: true,
    nextItems,
    delta: clamped,
    clampedAtMax: maxStock !== null && addQty > maxStock,
    maxStock,
    key,
    itemToStore,
  };
}

export function resolveSetQtyDecision(currentItems, key, qty) {
  const found = (currentItems || []).find((i) => i.key === key);
  if (!found) {
    return { ok: false, nextItems: currentItems, reason: 'not_found', delta: 0 };
  }
  const maxStock = normalizeMaxStock(found.maxStock);
  if (maxStock === 0) {
    const nextItems = currentItems.filter((i) => i.key !== key);
    return { ok: false, nextItems, reason: 'out_of_stock', delta: -found.qty, maxStock: 0, removed: true };
  }
  const requested = Math.max(1, Math.floor(Number(qty) || 1));
  const clamped = maxStock !== null ? Math.min(maxStock, requested) : requested;
  const clampedAtMax = maxStock !== null && requested > maxStock;
  const delta = clamped - found.qty;
  const nextItems = currentItems.map((i) => (i.key === key ? { ...i, qty: clamped } : i));
  return { ok: true, nextItems, delta, qty: clamped, maxStock, clampedAtMax };
}

function effectiveUnitPrice(product) {
  const base = Number(product?.price || 0);
  const sale = Number(product?.salePrice ?? product?.sale_price);
  if (Number.isFinite(sale) && sale > 0 && sale < base) return sale;
  return base;
}

/**
 * Reconciles persisted cart items against live product docs returned from Firestore.
 * productsById maps productId -> product | null (null = confirmed missing/deleted).
 * Products NOT present as keys in productsById are treated as transient fetch errors and left untouched.
 */
export function reconcileCartWithCatalog(currentItems, productsById) {
  const nextItems = [];
  const notices = [];
  let changed = false;

  for (const item of currentItems || []) {
    const pid = String(item?.product_id || '').trim();
    if (!pid || !productsById.has(pid)) {
      nextItems.push(item);
      continue;
    }

    const product = productsById.get(pid);
    if (!product || product.active !== true || product.deleted === true) {
      changed = true;
      notices.push(`محصول «${item.name || pid}» دیگر فعال یا موجود نیست و از سبد خرید حذف شد.`);
      continue;
    }

    const variants = Array.isArray(product.variants) ? product.variants : [];
    const cleanSize = String(item.size || '').trim();
    const cleanColor = String(item.color || '').trim();
    let liveStock = null;
    let liveSku = item.variantSku || product.code || '';
    let liveVariantId = String(item.variantId || '').trim();

    if (variants.length > 0) {
      const matched =
        (liveVariantId && variants.find((v) => String(v.variantId || '') === liveVariantId)) ||
        variants.find(
          (v) =>
            String(v.size || '').trim() === cleanSize &&
            String(v.color || '').trim() === cleanColor
        ) ||
        (!cleanColor ? variants.find((v) => String(v.size || '').trim() === cleanSize) : null);

      if (!matched || matched.active === false) {
        changed = true;
        notices.push(
          `تنوع «${product.name} (${[cleanSize, cleanColor].filter(Boolean).join(' / ')})» دیگر عرضه نمی‌شود و از سبد خرید حذف شد.`
        );
        continue;
      }

      liveStock = Math.max(0, Math.floor(Number(matched.stock ?? 0) || 0));
      liveSku = String(matched.sku || liveSku);
      liveVariantId = String(matched.variantId || liveVariantId);
    } else {
      liveStock = Math.max(0, Math.floor(Number(product.stock ?? 0) || 0));
      liveVariantId = liveVariantId || product.defaultVariantId || 'DEFAULT';
    }

    if (liveStock <= 0) {
      changed = true;
      notices.push(
        `موجودی «${product.name} (${[cleanSize, cleanColor].filter(Boolean).join(' / ')})» به پایان رسیده و از سبد خرید حذف شد.`
      );
      continue;
    }

    const livePrice = effectiveUnitPrice(product);
    const liveName = String(product.name || item.name || '').trim();
    const liveImage =
      Array.isArray(product.images) && product.images[0] ? String(product.images[0]) : item.image || '';

    const prevPrice = Number(item.price || 0);
    if (prevPrice !== livePrice) {
      changed = true;
      notices.push(`قیمت «${liveName}» مطابق قیمت به‌روز فروشگاه تغییر یافت.`);
    }

    const prevQty = Math.max(1, Math.floor(Number(item.qty) || 1));
    const nextQty = Math.min(prevQty, liveStock);
    if (nextQty < prevQty) {
      changed = true;
      notices.push(
        `تعداد «${liveName} (${cleanSize})» به دلیل کاهش موجودی از ${prevQty} به ${nextQty} عدد تغییر کرد.`
      );
    }

    if (
      item.name !== liveName ||
      item.image !== liveImage ||
      item.variantSku !== liveSku ||
      item.variantId !== liveVariantId ||
      item.maxStock !== liveStock ||
      item.qty !== nextQty ||
      prevPrice !== livePrice
    ) {
      changed = true;
    }

    nextItems.push({
      ...item,
      name: liveName,
      code: String(product.code || item.code || ''),
      image: liveImage,
      price: livePrice,
      variantId: liveVariantId,
      variantSku: liveSku,
      maxStock: liveStock,
      qty: nextQty,
    });
  }

  return { nextItems, notices, changed };
}
