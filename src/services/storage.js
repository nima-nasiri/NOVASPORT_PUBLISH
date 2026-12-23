import { getAdminCsrfHeaders, notifyAdminSessionExpired } from '@/services/adminAuth';

export const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
export const ALLOWED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/pjpeg',
  'image/png',
  'image/webp',
  'image/avif',
]);
const ALLOWED_EXT_RE = /\.(jpe?g|png|webp|avif)$/i;

export function validateImageFile(file) {
  if (!file) {
    return 'هیچ فایلی انتخاب نشده است.';
  }
  const type = String(file.type || '').toLowerCase();
  const name = String(file.name || '');
  const typeAllowed = type
    ? ALLOWED_IMAGE_TYPES.has(type) || (type === 'application/octet-stream' && ALLOWED_EXT_RE.test(name))
    : ALLOWED_EXT_RE.test(name);
  if (!typeAllowed) {
    return 'فرمت تصویر مجاز نیست. فقط JPG، PNG، WebP و AVIF قابل بارگذاری هستند.';
  }
  if (file.size <= 0) {
    return 'فایل انتخاب‌شده خالی است.';
  }
  if (file.size > MAX_IMAGE_SIZE_BYTES) {
    return 'حجم هر تصویر نباید بیشتر از ۵ مگابایت باشد.';
  }
  return null;
}

async function fetchAdminMedia(url, init) {
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: getAdminCsrfHeaders(init?.headers || {}),
  });

  if (res.status === 401) {
    const data = await res.json().catch(() => ({}));
    const msg = data.message || 'نشست مدیریت منقضی شده است. لطفاً دوباره وارد شوید.';
    notifyAdminSessionExpired(msg);
    throw new Error(msg);
  }

  return res;
}

/**
 * Checks whether server-side primary media storage (Cloudinary) is configured.
 * Cloudflare R2 status is returned as optional/inactive metadata without causing warnings.
 */
export async function getStorageStatus() {
  const res = await fetch('/api/media/status', { credentials: 'include' });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    return {
      ok: false,
      provider: 'cloudinary',
      primaryProvider: 'cloudinary',
      configured: false,
      ready: false,
      cloudNameFormatValid: false,
      issueCode: 'status_unreachable',
      issueMessageFa: 'بررسی وضعیت سرویس ذخیره‌سازی تصاویر ناموفق بود.',
      r2: { enabled: false, active: false, optional: true, configured: false, ready: false },
    };
  }
  return data;
}

/**
 * Fetches a read-only dry-run migration plan for legacy Cloudinary assets (admin session required).
 */
export async function getMediaMigrationPlan() {
  const res = await fetchAdminMedia('/api/admin/media/migration-plan', {
    method: 'GET',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'دریافت گزارش بررسی مهاجرت تصاویر ناموفق بود.');
  }
  return data;
}

/**
 * Runs a live PUT -> HEAD -> GET -> DELETE probe against the configured Cloudflare R2 bucket.
 */
export async function verifyR2Connection() {
  const res = await fetchAdminMedia('/api/admin/media/verify-r2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !data.steps) {
    throw new Error(data.message || 'آزمایش اتصال Cloudflare R2 ناموفق بود.');
  }
  return data;
}

/**
 * Runs a safe, bounded, non-destructive Cloudinary -> R2 batch copy (keeps legacy Cloudinary files intact).
 * @param {number} [limit]
 */
export async function runMediaMigrationBatch(limit = 5) {
  const safeLimit = Math.max(1, Math.min(10, Math.floor(Number(limit || 5))));
  const res = await fetchAdminMedia('/api/admin/media/migrate-batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ limit: safeLimit }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 207) {
    throw new Error(data.message || 'اجرای انتقال تدریجی تصاویر ناموفق بود.');
  }
  return data;
}

/**
 * Uploads a single image through the authenticated Express endpoint to Cloudflare R2
 * using XMLHttpRequest so real upload progress (0-100%) is reported cleanly.
 * Protected by the HttpOnly password-only admin session cookie + CSRF header.
 * @param {File} file
 * @param {{ scope?: string, onPercent?: (pct: number) => void }} [options]
 */
export function uploadImage(file, { scope = 'products', onPercent = undefined } = {}) {
  const validationError = validateImageFile(file);
  if (validationError) {
    return Promise.reject(new Error(validationError));
  }

  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', file);
    form.append('scope', scope);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/media/upload', true);
    xhr.withCredentials = true;
    xhr.timeout = 45_000;

    const headers = getAdminCsrfHeaders();
    for (const [k, v] of Object.entries(headers)) {
      if (v != null && v !== '') {
        xhr.setRequestHeader(k, String(v));
      }
    }

    xhr.upload.onprogress = (ev) => {
      if (typeof onPercent === 'function' && ev.lengthComputable && ev.total > 0) {
        const pct = Math.max(0, Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
        onPercent(pct);
      }
    };

    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        data = {};
      }

      if (xhr.status === 401) {
        const msg = data.message || 'نشست مدیریت منقضی شده است. لطفاً دوباره وارد شوید.';
        notifyAdminSessionExpired(msg);
        reject(new Error(msg));
        return;
      }

      if (xhr.status < 200 || xhr.status >= 300 || !data.ok || !data.url) {
        /** @type {Error & { code?: string }} */
        const err = new Error(data.message || 'بارگذاری تصویر در Cloudinary ناموفق بود.');
        err.code = data.error || 'cloudinary_upload_failed';
        reject(err);
        return;
      }

      if (typeof onPercent === 'function') onPercent(100);
      resolve({
        url: data.url,
        publicId: data.publicId || '',
        provider: data.provider || 'cloudinary',
        cacheControl: data.cacheControl || null,
        width: data.width ?? null,
        height: data.height ?? null,
        format: data.format ?? null,
        bytes: data.bytes ?? file.size,
      });
    };

    xhr.onerror = () => {
      reject(new Error('خطای شبکه هنگام ارسال تصویر به سرور. لطفاً اتصال اینترنت را بررسی کرده و دوباره تلاش کنید.'));
    };

    xhr.ontimeout = () => {
      reject(new Error('زمان بارگذاری تصویر به پایان رسید. لطفاً با تصویر کم‌حجم‌تر یا اتصال پایدارتر دوباره تلاش کنید.'));
    };

    xhr.send(form);
  });
}

/**
 * Uploads multiple images sequentially with live byte-level progress and clear per-file error reporting.
 * @param {FileList | File[]} files
 * @param {{ scope?: string, onProgress?: (info: { completed: number, total: number, currentFile: string, percent: number }) => void }} [options]
 */
export async function uploadImages(files, { scope = 'products', onProgress = undefined } = {}) {
  const list = Array.from(files || []);
  const uploaded = [];
  const failed = [];

  for (let i = 0; i < list.length; i += 1) {
    const file = list[i];
    try {
      const result = await uploadImage(file, {
        scope,
        onPercent: (filePct) => {
          if (typeof onProgress === 'function') {
            const overall = Math.round(((i + filePct / 100) / Math.max(1, list.length)) * 100);
            onProgress({
              completed: i,
              total: list.length,
              currentFile: file?.name || `فایل ${i + 1}`,
              percent: overall,
            });
          }
        },
      });
      uploaded.push(result);
    } catch (err) {
      failed.push({
        fileName: file?.name || `فایل ${i + 1}`,
        message: err instanceof Error ? err.message : 'خطا در بارگذاری تصویر',
      });
    }
    if (typeof onProgress === 'function') {
      onProgress({
        completed: i + 1,
        total: list.length,
        currentFile: file?.name || '',
        percent: Math.round(((i + 1) / Math.max(1, list.length)) * 100),
      });
    }
  }

  return { uploaded, failed };
}

/**
 * Deletes an uploaded image (Cloudflare R2 or legacy Cloudinary) by its publicId via the authenticated server endpoint.
 */
export async function deleteImage(publicId) {
  const cleanId = String(publicId || '').trim();
  if (!cleanId) return { ok: true, skipped: true };

  const res = await fetchAdminMedia('/api/media/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ publicId: cleanId }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'حذف تصویر از فضای ذخیره‌سازی ناموفق بود.');
  }
  return data;
}

export const storageService = {
  MAX_IMAGE_SIZE_BYTES,
  ALLOWED_IMAGE_TYPES,
  validateImageFile,
  getStorageStatus,
  getMediaMigrationPlan,
  verifyR2Connection,
  runMediaMigrationBatch,
  uploadImage,
  uploadImages,
  deleteImage,
};
