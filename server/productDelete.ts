import crypto from 'node:crypto';

export interface ProductDeleteDeps {
  databaseId: string;
  firestoreRestGet: (
    docPath: string,
    bearerToken?: string
  ) => Promise<{ status: number; data: Record<string, unknown> | null; errorMessage?: string }>;
  firestoreRestQuery: (
    collectionId: string,
    filters: Array<{ field: string; op: 'EQUAL' | 'NOT_EQUAL' | 'GREATER_THAN' | 'LESS_THAN'; value: unknown }>,
    bearerToken: string,
    limit?: number,
    parentDocPath?: string
  ) => Promise<{ ok: boolean; status: number; docs: Array<Record<string, unknown>>; error?: string }>;
  firestoreRestListDocs: (
    collectionPath: string,
    bearerToken: string,
    pageSize?: number,
    maxPages?: number
  ) => Promise<{
    ok: boolean;
    status: number;
    docs: Array<Record<string, unknown>>;
    error?: string;
    errorStatus?: string;
  }>;
  firestoreRestPatch: (
    docPath: string,
    fieldsObj: Record<string, unknown>,
    bearerToken: string,
    serverTimestampFields?: string[]
  ) => Promise<{ ok: boolean; status: number; error?: string }>;
  firestoreRestDelete: (
    docPath: string,
    bearerToken: string
  ) => Promise<{ ok: boolean; status: number; error?: string }>;
  /**
   * Returns true if publicId belongs to a valid managed provider (R2 `r2:...` or legacy Cloudinary ID).
   */
  isValidMediaPublicId: (publicId: string) => boolean;
  /**
   * Provider-aware delete: routes `r2:...` to Cloudflare R2 and legacy IDs to Cloudinary.
   */
  deleteMediaAsset: (publicId: string) => Promise<{ ok: boolean; provider?: string; error?: string }>;
  log?: {
    warn?: (...args: unknown[]) => void;
    error?: (...args: unknown[]) => void;
  };
}

export interface ProductDeleteResult {
  httpStatus: number;
  body: Record<string, unknown>;
}

export async function executeDeleteProduct(
  deps: ProductDeleteDeps,
  params: { productId: string; adminToken: string; traceId?: string }
): Promise<ProductDeleteResult> {
  const traceId = params.traceId || `del_${crypto.randomBytes(4).toString('hex')}`;
  const productId = String(params.productId || '').trim();
  const warn = deps.log?.warn ?? console.warn;
  const error = deps.log?.error ?? console.error;

  if (!productId || !/^[a-zA-Z0-9_-]{1,128}$/.test(productId)) {
    return {
      httpStatus: 400,
      body: {
        ok: false,
        traceId,
        error: 'invalid_product_id',
        message: 'شناسه محصول برای حذف نامعتبر است.',
      },
    };
  }

  if (!params.adminToken) {
    error(`[products/delete] auth unavailable: trace=${traceId} productId=${productId}`);
    return {
      httpStatus: 503,
      body: {
        ok: false,
        traceId,
        error: 'firestore_admin_auth_missing',
        message: `اتصال احراز هویت مدیر به Firestore برقرار نیست. لطفاً مجدداً وارد پنل مدیریت شوید [پیگیری: ${traceId}].`,
      },
    };
  }

  const httpForFsError = (st: number) => (st === 403 ? 403 : st === 404 ? 404 : st === 401 ? 401 : 502);
  const msgForFsError = (st: number, fallback: string) => {
    if (st === 403) return `دسترسی لازم در Firestore رد شد (403 PERMISSION_DENIED) [پیگیری: ${traceId}].`;
    if (st === 401) return `احراز هویت مدیر در Firebase منقضی یا نامعتبر است (401) [پیگیری: ${traceId}].`;
    if (st === 404) return `سند مورد نظر در دیتابیس یافت نشد (404) [پیگیری: ${traceId}].`;
    return `${fallback} [پیگیری: ${traceId}].`;
  };

  const prodPath = `products/${encodeURIComponent(productId)}`;
  const prodRes = await deps.firestoreRestGet(prodPath, params.adminToken);
  if (prodRes.status === 404) {
    warn(`[products/delete] product not found: trace=${traceId} db=${deps.databaseId} path=products/${productId} http=404`);
    return {
      httpStatus: 404,
      body: {
        ok: false,
        traceId,
        error: 'product_not_found',
        message: 'محصول مورد نظر یافت نشد یا قبلاً حذف شده است.',
      },
    };
  }
  if (prodRes.status !== 200 || !prodRes.data) {
    error(
      `[products/delete] product read failed: trace=${traceId} db=${deps.databaseId} path=products/${productId} http=${prodRes.status} msg=${JSON.stringify((prodRes.errorMessage || '').slice(0, 200))}`
    );
    return {
      httpStatus: httpForFsError(prodRes.status),
      body: {
        ok: false,
        traceId,
        error: prodRes.status === 403 ? 'product_read_permission_denied' : 'product_read_failed',
        message: msgForFsError(prodRes.status, 'خطا در خواندن اطلاعات محصول از دیتابیس'),
      },
    };
  }

  const product = prodRes.data;
  const productName = String(product.name || product.code || productId);

  // Check historical order references to preserve order history integrity
  const orderCheck = await deps.firestoreRestQuery(
    'orderItems',
    [{ field: 'productId', op: 'EQUAL', value: productId }],
    params.adminToken,
    1
  );
  if (!orderCheck.ok) {
    error(
      `[products/delete] orderItems check failed: trace=${traceId} db=${deps.databaseId} path=orderItems?productId=${productId} http=${orderCheck.status} msg=${JSON.stringify((orderCheck.error || '').slice(0, 200))}`
    );
    return {
      httpStatus: httpForFsError(orderCheck.status),
      body: {
        ok: false,
        traceId,
        error: orderCheck.status === 403 ? 'order_reference_permission_denied' : 'order_reference_check_failed',
        message: msgForFsError(
          orderCheck.status,
          'بررسی سوابق سفارش‌های مرتبط با این محصول ناموفق بود. برای ایمنی داده‌ها حذف انجام نشد'
        ),
      },
    };
  }

  const variantsPath = `products/${encodeURIComponent(productId)}/variants`;
  const variantsRes = await deps.firestoreRestListDocs(variantsPath, params.adminToken, 200, 5);
  if (!variantsRes.ok) {
    error(
      `[products/delete] variants list failed: trace=${traceId} db=${deps.databaseId} path=products/${productId}/variants http=${variantsRes.status} status=${variantsRes.errorStatus || 'UNKNOWN'} msg=${JSON.stringify((variantsRes.error || '').slice(0, 200))}`
    );
    return {
      httpStatus: httpForFsError(variantsRes.status),
      body: {
        ok: false,
        traceId,
        error: variantsRes.status === 403 ? 'variants_read_permission_denied' : 'variants_read_failed',
        message: msgForFsError(variantsRes.status, 'خواندن تنوع‌های محصول از دیتابیس ناموفق بود'),
      },
    };
  }

  const hasOrderHistory = orderCheck.docs.length > 0;
  if (hasOrderHistory) {
    const patchRes = await deps.firestoreRestPatch(
      prodPath,
      { active: false, deleted: true },
      params.adminToken,
      ['deletedAt', 'updatedAt']
    );
    if (!patchRes.ok) {
      error(
        `[products/delete] soft-delete patch failed: trace=${traceId} db=${deps.databaseId} path=products/${productId} http=${patchRes.status} msg=${JSON.stringify((patchRes.error || '').slice(0, 200))}`
      );
      return {
        httpStatus: httpForFsError(patchRes.status),
        body: {
          ok: false,
          traceId,
          error: patchRes.status === 403 ? 'product_soft_delete_permission_denied' : 'product_soft_delete_failed',
          message: msgForFsError(
            patchRes.status,
            'آرشیو کردن محصول در دیتابیس ناموفق بود. لطفاً دسترسی نوشتن Firestore را بررسی کنید'
          ),
        },
      };
    }

    let deactivatedVariantsCount = 0;
    for (const v of variantsRes.docs) {
      const vid = String(v.id || '').trim();
      if (!vid) continue;
      const vPatch = await deps
        .firestoreRestPatch(
          `products/${encodeURIComponent(productId)}/variants/${encodeURIComponent(vid)}`,
          { active: false },
          params.adminToken,
          ['updatedAt']
        )
        .catch(() => ({ ok: false, status: 0, error: 'network_error' }));
      if (vPatch.ok) {
        deactivatedVariantsCount += 1;
      } else {
        warn(
          `[products/delete] variant deactivate failed: trace=${traceId} path=products/${productId}/variants/${vid} http=${vPatch.status}`
        );
      }
    }

    return {
      httpStatus: 200,
      body: {
        ok: true,
        traceId,
        mode: 'soft_deleted',
        reason: 'referenced_in_orders',
        productId,
        productName,
        deactivatedVariantsCount,
        message: `محصول «${productName}» در سوابق سفارش‌های قبلی ثبت شده است؛ بنابراین برای حفظ تاریخچه سفارش‌ها به‌صورت ایمن آرشیو و از فروشگاه مخفی شد.`,
      },
    };
  }

  // Hard delete: first delete all variants, then the product document
  let deletedVariantsCount = 0;
  for (const v of variantsRes.docs) {
    const vid = String(v.id || '').trim();
    if (!vid) continue;
    const vDel = await deps.firestoreRestDelete(
      `products/${encodeURIComponent(productId)}/variants/${encodeURIComponent(vid)}`,
      params.adminToken
    );
    if (!vDel.ok) {
      error(
        `[products/delete] variant delete failed: trace=${traceId} db=${deps.databaseId} path=products/${productId}/variants/${vid} http=${vDel.status} msg=${JSON.stringify((vDel.error || '').slice(0, 200))}`
      );
      return {
        httpStatus: httpForFsError(vDel.status),
        body: {
          ok: false,
          traceId,
          error: vDel.status === 403 ? 'variant_delete_permission_denied' : 'variant_delete_failed',
          message: msgForFsError(vDel.status, 'حذف برخی تنوع‌های محصول ناموفق بود'),
        },
      };
    }
    deletedVariantsCount += 1;
  }

  const prodDel = await deps.firestoreRestDelete(prodPath, params.adminToken);
  if (!prodDel.ok) {
    error(
      `[products/delete] product doc delete failed: trace=${traceId} db=${deps.databaseId} path=products/${productId} http=${prodDel.status} msg=${JSON.stringify((prodDel.error || '').slice(0, 200))}`
    );
    return {
      httpStatus: httpForFsError(prodDel.status),
      body: {
        ok: false,
        traceId,
        error: prodDel.status === 403 ? 'product_delete_permission_denied' : 'product_delete_failed',
        message: msgForFsError(prodDel.status, 'حذف سند محصول از دیتابیس ناموفق بود'),
      },
    };
  }

  // Cleanup media assets (both R2 and legacy Cloudinary) ONLY after DB delete succeeds
  // AND after verifying no other product shares the same publicId OR URL.
  const imageAssets = Array.isArray(product.imageAssets)
    ? (product.imageAssets as Array<Record<string, unknown>>)
    : [];
  const candidateMap = new Map<string, string>(); // publicId -> url
  for (const a of imageAssets) {
    const pid = String(a?.publicId || '').trim();
    const url = String(a?.url || '').trim();
    if (pid && deps.isValidMediaPublicId(pid) && !candidateMap.has(pid)) {
      candidateMap.set(pid, url);
    }
  }
  const publicIds = [...candidateMap.keys()];

  let deletedImagesCount = 0;
  const sharedSkippedIds: string[] = [];
  const mediaWarnings: string[] = [];

  if (publicIds.length > 0) {
    const otherProductsRes = await deps.firestoreRestListDocs('products', params.adminToken, 300, 5);
    if (!otherProductsRes.ok) {
      warn(
        `[products/delete] skip media cleanup (product scan failed): trace=${traceId} http=${otherProductsRes.status}`
      );
      mediaWarnings.push(...publicIds);
    } else {
      const usedPublicIds = new Set<string>();
      const usedUrls = new Set<string>();
      for (const other of otherProductsRes.docs) {
        if (String(other.id || '') === productId) continue;
        const otherAssets = Array.isArray(other.imageAssets)
          ? (other.imageAssets as Array<Record<string, unknown>>)
          : [];
        for (const asset of otherAssets) {
          const pId = String(asset?.publicId || '').trim();
          const u = String(asset?.url || '').trim();
          if (pId) usedPublicIds.add(pId);
          if (u) usedUrls.add(u);
        }
        const otherImages = Array.isArray(other.images) ? other.images : [];
        for (const u of otherImages) {
          const clean = String(u || '').trim();
          if (clean) usedUrls.add(clean);
        }
      }
      for (const pid of publicIds) {
        const url = candidateMap.get(pid) || '';
        if (usedPublicIds.has(pid) || (url && usedUrls.has(url))) {
          sharedSkippedIds.push(pid);
          continue;
        }
        const imgDel = await deps.deleteMediaAsset(pid);
        if (imgDel.ok) {
          deletedImagesCount += 1;
        } else {
          mediaWarnings.push(pid);
        }
      }
    }
  }

  return {
    httpStatus: 200,
    body: {
      ok: true,
      traceId,
      mode: 'hard_deleted',
      productId,
      productName,
      deletedVariantsCount,
      deletedImagesCount,
      sharedSkippedIds,
      mediaWarnings,
      cloudinaryWarnings: mediaWarnings, // backward-compatible alias
      message:
        mediaWarnings.length > 0
          ? `محصول «${productName}» به‌طور کامل از دیتابیس حذف شد، اما پاک‌سازی ${mediaWarnings.length} فایل تصویر با خطا مواجه شد.`
          : sharedSkippedIds.length > 0
            ? `محصول «${productName}» حذف شد (${sharedSkippedIds.length} تصویر مشترک با سایر محصولات نگه داشته شد).`
            : `محصول «${productName}» به‌طور کامل از فروشگاه و دیتابیس حذف شد.`,
    },
  };
}
