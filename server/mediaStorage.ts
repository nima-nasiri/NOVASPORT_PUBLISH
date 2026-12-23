import crypto from 'node:crypto';

export type MediaProvider = 'r2' | 'cloudinary';
export type PublicMediaScope = 'products' | 'categories' | 'store';

export const PUBLIC_MEDIA_SCOPES = new Set<string>(['products', 'categories', 'store']);
export const PRIVATE_MEDIA_SCOPES = new Set<string>(['receipts', 'orders', 'private', 'customers']);
export const R2_PUBLIC_ID_PREFIX = 'r2:';
export const R2_DEFAULT_BUCKET = 'nova-sport-assets';
export const R2_CACHE_CONTROL_IMMUTABLE = 'public, max-age=31536000, immutable';
export const MAX_MEDIA_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_MEDIA_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
]);

export const VALID_R2_KEY_RE = /^nova-sport\/(products|categories|store)\/[a-zA-Z0-9_.\-]{4,140}$/;
export const VALID_CLOUDINARY_ID_RE = /^nova-sport\/(products|categories|store)\/[a-zA-Z0-9_.\-]+$/;
const ACCOUNT_ID_RE = /^[a-f0-9]{16,64}$/i;
const BUCKET_NAME_RE = /^[a-z0-9][a-z0-9\-]{1,61}[a-z0-9]$/;

export interface R2Config {
  configured: boolean;
  ready: boolean;
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  endpointHost: string;
  publicBaseUrl: string;
  publicBaseUrlMode: 'custom_domain' | 'r2_dev' | 'unconfigured';
  missingKeys: string[];
  issueCode: string | null;
  issueMessageFa: string | null;
}

function stripQuotes(raw: string | undefined): string {
  const s = String(raw || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = stripQuotes(raw).replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (u.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(u.hostname)) return '';
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function getR2Config(env: NodeJS.ProcessEnv = process.env): R2Config {
  const accountId = stripQuotes(env.R2_ACCOUNT_ID);
  const accessKeyId = stripQuotes(env.R2_ACCESS_KEY_ID);
  const secretAccessKey = stripQuotes(env.R2_SECRET_ACCESS_KEY);
  const bucket = stripQuotes(env.R2_BUCKET) || R2_DEFAULT_BUCKET;
  const customDomainRaw = stripQuotes(env.R2_CUSTOM_DOMAIN);
  const publicBaseRaw = stripQuotes(env.R2_PUBLIC_BASE_URL);
  const devUrlRaw = stripQuotes(env.R2_DEV_URL);
  const isProd = env.NODE_ENV === 'production';

  const customUrl = normalizeBaseUrl(
    customDomainRaw
      ? /^https?:\/\//i.test(customDomainRaw)
        ? customDomainRaw
        : `https://${customDomainRaw}`
      : publicBaseRaw
  );
  const devUrl = normalizeBaseUrl(devUrlRaw);

  let publicBaseUrl = '';
  let publicBaseUrlMode: R2Config['publicBaseUrlMode'] = 'unconfigured';
  if (isProd && customUrl) {
    publicBaseUrl = customUrl;
    publicBaseUrlMode = 'custom_domain';
  } else if (customUrl && !/\.r2\.dev$/i.test(new URL(customUrl).hostname)) {
    publicBaseUrl = customUrl;
    publicBaseUrlMode = 'custom_domain';
  } else if (devUrl) {
    publicBaseUrl = devUrl;
    publicBaseUrlMode = 'r2_dev';
  } else if (customUrl) {
    publicBaseUrl = customUrl;
    publicBaseUrlMode = /\.r2\.dev$/i.test(new URL(customUrl).hostname) ? 'r2_dev' : 'custom_domain';
  }

  const missingKeys: string[] = [];
  if (!accountId) missingKeys.push('R2_ACCOUNT_ID');
  if (!accessKeyId) missingKeys.push('R2_ACCESS_KEY_ID');
  if (!secretAccessKey) missingKeys.push('R2_SECRET_ACCESS_KEY');
  if (!publicBaseUrl) missingKeys.push(isProd ? 'R2_CUSTOM_DOMAIN' : 'R2_DEV_URL (یا R2_CUSTOM_DOMAIN)');

  const configured = Boolean(accountId && accessKeyId && secretAccessKey && publicBaseUrl);
  let issueCode: string | null = null;
  let issueMessageFa: string | null = null;

  if (!configured) {
    issueCode = 'r2_secrets_missing';
    issueMessageFa = `تنظیمات Cloudflare R2 در Secrets سرور کامل نیست. متغیرهای باقی‌مانده: ${missingKeys.join('، ')}.`;
  } else if (!ACCOUNT_ID_RE.test(accountId)) {
    issueCode = 'invalid_r2_account_id';
    issueMessageFa = 'مقدار R2_ACCOUNT_ID در Secrets سرور معتبر نیست (شناسه هگزادسیمال حساب Cloudflare).';
  } else if (!BUCKET_NAME_RE.test(bucket)) {
    issueCode = 'invalid_r2_bucket';
    issueMessageFa = `نام Bucket نامعتبر است (${bucket}).`;
  }

  const ready = configured && !issueCode;
  return {
    configured,
    ready,
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    endpointHost: accountId ? `${accountId}.r2.cloudflarestorage.com` : '',
    publicBaseUrl,
    publicBaseUrlMode,
    missingKeys,
    issueCode,
    issueMessageFa,
  };
}

/**
 * Resolves the active primary media storage provider.
 * Defaults strictly to 'cloudinary'. Cloudflare R2 is only activated when
 * explicitly opted in via STORAGE_PROVIDER=r2 AND real R2 credentials are ready.
 */
export function getPrimaryStorageProvider(env: NodeJS.ProcessEnv = process.env): MediaProvider {
  const requested = stripQuotes(env.STORAGE_PROVIDER).toLowerCase();
  if (requested === 'r2' && getR2Config(env).ready) {
    return 'r2';
  }
  return 'cloudinary';
}

/**
 * Validates binary magic bytes strictly — blocks SVG, HTML, JS, PDF, polyglots, and spoofed MIME types.
 */
export function detectStrictImageMime(buf: Buffer): string | null {
  if (!buf || buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  // AVIF: ....ftypavif / ftypavis / ftypmif1
  if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1') {
      return 'image/avif';
    }
  }
  return null;
}

export function extForMime(mime: string): string {
  switch (mime) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/avif':
      return 'avif';
    default:
      return 'bin';
  }
}

export function assertPublicMediaScope(rawScope: string): { ok: true; scope: PublicMediaScope } | { ok: false; error: string; message: string } {
  const clean = String(rawScope || 'products').trim().toLowerCase();
  if (PRIVATE_MEDIA_SCOPES.has(clean)) {
    return {
      ok: false,
      error: 'private_scope_forbidden_in_public_bucket',
      message: 'تصاویر خصوصی مشتریان و رسیدهای پرداخت هرگز نباید در Bucket عمومی محصولات ذخیره شوند.',
    };
  }
  if (!PUBLIC_MEDIA_SCOPES.has(clean)) {
    return {
      ok: false,
      error: 'invalid_media_scope',
      message: 'دامنه ذخیره‌سازی تصویر نامعتبر است.',
    };
  }
  return { ok: true, scope: clean as PublicMediaScope };
}

export function buildSafeR2ObjectKey(scope: PublicMediaScope, detectedMime: string): string {
  const ext = extForMime(detectedMime);
  const stamp = Date.now().toString(36);
  const rand = crypto.randomBytes(10).toString('hex');
  return `nova-sport/${scope}/${stamp}-${rand}.${ext}`;
}

export function toR2PublicId(key: string): string {
  return `${R2_PUBLIC_ID_PREFIX}${key}`;
}

export function isValidR2ObjectKey(key: string): boolean {
  const clean = String(key || '').trim();
  return Boolean(clean && !clean.includes('..') && !clean.includes('\\') && VALID_R2_KEY_RE.test(clean));
}

export function parseMediaIdentifier(publicId: string): {
  provider: MediaProvider | null;
  key: string;
} {
  const clean = String(publicId || '').trim();
  if (!clean || clean.includes('..') || clean.includes('\\')) {
    return { provider: null, key: '' };
  }
  if (clean.startsWith(R2_PUBLIC_ID_PREFIX)) {
    const key = clean.slice(R2_PUBLIC_ID_PREFIX.length);
    return isValidR2ObjectKey(key) ? { provider: 'r2', key } : { provider: null, key: '' };
  }
  if (VALID_CLOUDINARY_ID_RE.test(clean)) {
    return { provider: 'cloudinary', key: clean };
  }
  return { provider: null, key: '' };
}

export function isLegacyCloudinaryUrl(url: string): boolean {
  try {
    const u = new URL(String(url || '').trim());
    return u.hostname === 'res.cloudinary.com';
  } catch {
    return false;
  }
}

export function buildR2PublicUrl(cfg: R2Config, key: string): string {
  const cleanKey = key.replace(/^\/+/, '');
  return `${cfg.publicBaseUrl.replace(/\/+$/, '')}/${cleanKey}`;
}

// ---------------------------------------------------------------------------
// Zero-Dependency AWS SigV4 (AWS4-HMAC-SHA256) for Cloudflare R2 S3 API
// ---------------------------------------------------------------------------
function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeRfc3986Path(objectKey: string): string {
  return objectKey
    .split('/')
    .map((seg) =>
      encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    )
    .join('/');
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

export function signR2S3Request(params: {
  cfg: R2Config;
  method: 'PUT' | 'DELETE' | 'HEAD' | 'GET';
  objectKey: string;
  payloadHash: string;
  headers?: Record<string, string>;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const { amzDate, dateStamp } = formatAmzDate(params.now || new Date());
  const region = 'auto';
  const service = 's3';
  const host = params.cfg.endpointHost;
  const canonicalUri = `/${encodeURIComponent(params.cfg.bucket)}/${encodeRfc3986Path(params.objectKey)}`;

  const reqHeaders: Record<string, string> = {
    host,
    'x-amz-content-sha256': params.payloadHash,
    'x-amz-date': amzDate,
  };
  for (const [k, v] of Object.entries(params.headers || {})) {
    if (v !== undefined && v !== null && v !== '') {
      reqHeaders[k.toLowerCase()] = String(v).trim();
    }
  }

  const sortedKeys = Object.keys(reqHeaders).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${reqHeaders[k].replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalRequest = [
    params.method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    params.payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${params.cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${params.cfg.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const finalHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(reqHeaders)) {
    if (k !== 'host') finalHeaders[k] = v;
  }
  finalHeaders.authorization = authorization;

  return {
    url: `https://${host}${canonicalUri}`,
    headers: finalHeaders,
  };
}

export async function uploadBufferToR2(params: {
  cfg: R2Config;
  buffer: Buffer;
  detectedMime: string;
  scope: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | {
      ok: true;
      provider: 'r2';
      key: string;
      publicId: string;
      url: string;
      contentType: string;
      cacheControl: string;
      bytes: number;
      format: string;
    }
  | { ok: false; error: string; status?: number; message: string }
> {
  const scopeCheck = assertPublicMediaScope(params.scope);
  if (!scopeCheck.ok) return scopeCheck;

  if (!params.cfg.ready) {
    return {
      ok: false,
      error: params.cfg.issueCode || 'r2_not_configured',
      status: 503,
      message: params.cfg.issueMessageFa || 'تنظیمات Cloudflare R2 در سرور تکمیل نشده است.',
    };
  }
  if (!params.buffer || params.buffer.length === 0) {
    return { ok: false, error: 'missing_file', status: 400, message: 'فایل تصویری ارسال نشده است.' };
  }
  if (params.buffer.length > MAX_MEDIA_BYTES) {
    return { ok: false, error: 'file_too_large', status: 400, message: 'حجم فایل تصویر بیش از ۵ مگابایت است.' };
  }

  const realMime = detectStrictImageMime(params.buffer);
  if (!realMime || !ALLOWED_MEDIA_MIME_TYPES.has(realMime) || realMime !== params.detectedMime) {
    return {
      ok: false,
      error: 'invalid_file_type',
      status: 400,
      message: 'فرمت واقعی فایل مجاز نیست. فقط تصاویر JPG، PNG، WebP و AVIF پذیرفته می‌شوند.',
    };
  }

  const key = buildSafeR2ObjectKey(scopeCheck.scope, realMime);
  const payloadHash = sha256Hex(params.buffer);
  const signed = signR2S3Request({
    cfg: params.cfg,
    method: 'PUT',
    objectKey: key,
    payloadHash,
    headers: {
      'content-type': realMime,
      'cache-control': R2_CACHE_CONTROL_IMMUTABLE,
      'content-length': String(params.buffer.length),
    },
  });

  const doFetch = params.fetchImpl ?? fetch;
  try {
    const res = await doFetch(signed.url, {
      method: 'PUT',
      headers: signed.headers,
      body: new Uint8Array(params.buffer),
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) {
      return {
        ok: false,
        error: `r2_put_http_${res.status}`,
        status: res.status,
        message: `ذخیره‌سازی تصویر در Cloudflare R2 ناموفق بود (HTTP ${res.status}).`,
      };
    }
    return {
      ok: true,
      provider: 'r2',
      key,
      publicId: toR2PublicId(key),
      url: buildR2PublicUrl(params.cfg, key),
      contentType: realMime,
      cacheControl: R2_CACHE_CONTROL_IMMUTABLE,
      bytes: params.buffer.length,
      format: extForMime(realMime),
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'network_error';
    return {
      ok: false,
      error: 'r2_network_error',
      status: 502,
      message: `ارتباط با Cloudflare R2 برقرار نشد (${reason.slice(0, 80)}).`,
    };
  }
}

export async function deleteObjectFromR2(params: {
  cfg: R2Config;
  objectKey: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; result?: string; error?: string; status?: number }> {
  if (!isValidR2ObjectKey(params.objectKey)) {
    return { ok: false, error: 'invalid_r2_key', status: 400 };
  }
  if (!params.cfg.ready) {
    return { ok: false, error: params.cfg.issueCode || 'r2_not_configured', status: 503 };
  }

  const signed = signR2S3Request({
    cfg: params.cfg,
    method: 'DELETE',
    objectKey: params.objectKey,
    payloadHash: sha256Hex(''),
  });

  const doFetch = params.fetchImpl ?? fetch;
  try {
    const res = await doFetch(signed.url, {
      method: 'DELETE',
      headers: signed.headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 200 || res.status === 204 || res.status === 404) {
      return { ok: true, result: res.status === 404 ? 'not_found' : 'deleted', status: res.status };
    }
    return { ok: false, error: `r2_delete_http_${res.status}`, status: res.status };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'r2_network_error', status: 502 };
  }
}

export async function headObjectInR2(params: {
  cfg: R2Config;
  objectKey: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; exists: boolean; status?: number; contentType?: string | null; cacheControl?: string | null }> {
  if (!isValidR2ObjectKey(params.objectKey) || !params.cfg.ready) {
    return { ok: false, exists: false };
  }
  const signed = signR2S3Request({
    cfg: params.cfg,
    method: 'HEAD',
    objectKey: params.objectKey,
    payloadHash: sha256Hex(''),
  });
  const doFetch = params.fetchImpl ?? fetch;
  try {
    const res = await doFetch(signed.url, {
      method: 'HEAD',
      headers: signed.headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) return { ok: true, exists: false, status: 404 };
    if (!res.ok) return { ok: false, exists: false, status: res.status };
    return {
      ok: true,
      exists: true,
      status: res.status,
      contentType: res.headers.get('content-type'),
      cacheControl: res.headers.get('cache-control'),
    };
  } catch {
    return { ok: false, exists: false };
  }
}

export interface MigrationAssetPlanItem {
  ownerType: 'product' | 'category' | 'store';
  ownerId: string;
  sourceProvider: 'cloudinary';
  sourceUrl: string;
  sourcePublicId: string;
  proposedR2Key: string;
  sharedAcrossCount: number;
  action: 'copy_and_verify_keep_source';
}

/**
 * Pure, read-only DRY-RUN migration plan builder.
 * Never mutates Firestore, never uploads, and never deletes any legacy Cloudinary asset.
 */
export function buildDryRunMigrationPlan(input: {
  r2Ready: boolean;
  publicBaseUrlMode: R2Config['publicBaseUrlMode'];
  products: Array<Record<string, unknown>>;
  categories: Array<Record<string, unknown>>;
  storeMain: Record<string, unknown> | null;
}): {
  mode: 'dry_run';
  destructive: false;
  r2Ready: boolean;
  publicBaseUrlMode: R2Config['publicBaseUrlMode'];
  counts: {
    legacyCloudinaryAssets: number;
    r2Assets: number;
    externalOrOtherUrls: number;
    sharedLegacyAssets: number;
  };
  items: MigrationAssetPlanItem[];
} {
  const rawLegacy: Array<{
    ownerType: 'product' | 'category' | 'store';
    ownerId: string;
    url: string;
    publicId: string;
  }> = [];
  let r2Assets = 0;
  let externalOrOtherUrls = 0;
  const urlRefCount = new Map<string, number>();

  const trackAsset = (
    ownerType: 'product' | 'category' | 'store',
    ownerId: string,
    url: string,
    publicId: string
  ) => {
    const cleanUrl = String(url || '').trim();
    const cleanPid = String(publicId || '').trim();
    if (!cleanUrl) return;
    if (cleanPid.startsWith(R2_PUBLIC_ID_PREFIX)) {
      r2Assets += 1;
      return;
    }
    if (isLegacyCloudinaryUrl(cleanUrl) || (cleanPid && VALID_CLOUDINARY_ID_RE.test(cleanPid))) {
      urlRefCount.set(cleanUrl, (urlRefCount.get(cleanUrl) || 0) + 1);
      rawLegacy.push({ ownerType, ownerId, url: cleanUrl, publicId: cleanPid });
      return;
    }
    externalOrOtherUrls += 1;
  };

  for (const p of input.products || []) {
    const pid = String(p.id || '');
    const assets = Array.isArray(p.imageAssets) ? (p.imageAssets as Array<Record<string, unknown>>) : [];
    if (assets.length > 0) {
      for (const a of assets) trackAsset('product', pid, String(a?.url || ''), String(a?.publicId || ''));
    } else if (Array.isArray(p.images)) {
      for (const u of p.images) trackAsset('product', pid, String(u || ''), '');
    }
  }

  for (const c of input.categories || []) {
    const cid = String(c.id || '');
    if (c.image) trackAsset('category', cid, String(c.image), String(c.imagePublicId || ''));
  }

  if (input.storeMain?.heroImage) {
    trackAsset('store', 'main', String(input.storeMain.heroImage), String(input.storeMain.heroImagePublicId || ''));
  }

  const items: MigrationAssetPlanItem[] = rawLegacy.map((item) => {
    const scopeFolder = item.ownerType === 'product' ? 'products' : item.ownerType === 'category' ? 'categories' : 'store';
    const hash = crypto.createHash('sha256').update(item.publicId || item.url).digest('hex').slice(0, 16);
    const extMatch = item.url.match(/\.(jpe?g|png|webp|avif)(?:$|\?)/i);
    const ext = extMatch ? extMatch[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
    return {
      ownerType: item.ownerType,
      ownerId: item.ownerId,
      sourceProvider: 'cloudinary',
      sourceUrl: item.url,
      sourcePublicId: item.publicId,
      proposedR2Key: `nova-sport/${scopeFolder}/migrated-${hash}.${ext}`,
      sharedAcrossCount: urlRefCount.get(item.url) || 1,
      action: 'copy_and_verify_keep_source',
    };
  });

  const sharedLegacyAssets = [...urlRefCount.values()].filter((n) => n > 1).length;

  return {
    mode: 'dry_run',
    destructive: false,
    r2Ready: input.r2Ready,
    publicBaseUrlMode: input.publicBaseUrlMode,
    counts: {
      legacyCloudinaryAssets: items.length,
      r2Assets,
      externalOrOtherUrls,
      sharedLegacyAssets,
    },
    items,
  };
}

// Minimal valid 1x1 transparent PNG (67 bytes) for live R2 PUT/HEAD/GET/DELETE probe
const PROBE_PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

/**
 * Uploads a validated image buffer to an explicit safe R2 object key (used by idempotent migration).
 */
export async function uploadBufferToExactR2Key(params: {
  cfg: R2Config;
  objectKey: string;
  buffer: Buffer;
  detectedMime: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | {
      ok: true;
      provider: 'r2';
      key: string;
      publicId: string;
      url: string;
      contentType: string;
      cacheControl: string;
      bytes: number;
    }
  | { ok: false; error: string; status?: number; message: string }
> {
  if (!isValidR2ObjectKey(params.objectKey)) {
    return { ok: false, error: 'invalid_r2_key', status: 400, message: 'کلید مقصد R2 معتبر نیست.' };
  }
  if (!params.cfg.ready) {
    return {
      ok: false,
      error: params.cfg.issueCode || 'r2_not_configured',
      status: 503,
      message: params.cfg.issueMessageFa || 'تنظیمات Cloudflare R2 در سرور تکمیل نشده است.',
    };
  }
  if (!params.buffer || params.buffer.length === 0) {
    return { ok: false, error: 'missing_file', status: 400, message: 'بافر تصویر خالی است.' };
  }
  if (params.buffer.length > MAX_MEDIA_BYTES) {
    return { ok: false, error: 'file_too_large', status: 400, message: 'حجم فایل تصویر بیش از ۵ مگابایت است.' };
  }
  const realMime = detectStrictImageMime(params.buffer);
  if (!realMime || !ALLOWED_MEDIA_MIME_TYPES.has(realMime) || realMime !== params.detectedMime) {
    return { ok: false, error: 'invalid_file_type', status: 400, message: 'نوع واقعی فایل مجاز نیست.' };
  }

  const payloadHash = sha256Hex(params.buffer);
  const signed = signR2S3Request({
    cfg: params.cfg,
    method: 'PUT',
    objectKey: params.objectKey,
    payloadHash,
    headers: {
      'content-type': realMime,
      'cache-control': R2_CACHE_CONTROL_IMMUTABLE,
      'content-length': String(params.buffer.length),
    },
  });

  const doFetch = params.fetchImpl ?? fetch;
  try {
    const res = await doFetch(signed.url, {
      method: 'PUT',
      headers: signed.headers,
      body: new Uint8Array(params.buffer),
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) {
      return {
        ok: false,
        error: `r2_put_http_${res.status}`,
        status: res.status,
        message: `آپلود در Cloudflare R2 ناموفق بود (HTTP ${res.status}).`,
      };
    }
    return {
      ok: true,
      provider: 'r2',
      key: params.objectKey,
      publicId: toR2PublicId(params.objectKey),
      url: buildR2PublicUrl(params.cfg, params.objectKey),
      contentType: realMime,
      cacheControl: R2_CACHE_CONTROL_IMMUTABLE,
      bytes: params.buffer.length,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'network_error';
    return {
      ok: false,
      error: 'r2_network_error',
      status: 502,
      message: `ارتباط با Cloudflare R2 برقرار نشد (${reason.slice(0, 80)}).`,
    };
  }
}

/**
 * Live R2 self-test: PUT -> HEAD -> public GET -> DELETE on a temporary 1x1 PNG probe.
 * Leaves zero stray objects in the bucket and never touches real product/order data.
 */
export async function verifyR2Connectivity(params: {
  cfg: R2Config;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  bucket: string;
  publicBaseUrlMode: R2Config['publicBaseUrlMode'];
  steps: {
    put: { ok: boolean; error?: string };
    head: { ok: boolean; exists?: boolean; contentType?: string | null; cacheControl?: string | null };
    publicGet: { ok: boolean; status?: number; contentType?: string | null; cacheControl?: string | null; error?: string };
    delete: { ok: boolean; result?: string; error?: string };
  };
  message: string;
}> {
  const { cfg } = params;
  const doFetch = params.fetchImpl ?? fetch;
  const steps = {
    put: { ok: false } as { ok: boolean; error?: string },
    head: { ok: false } as { ok: boolean; exists?: boolean; contentType?: string | null; cacheControl?: string | null },
    publicGet: { ok: false } as { ok: boolean; status?: number; contentType?: string | null; cacheControl?: string | null; error?: string },
    delete: { ok: false } as { ok: boolean; result?: string; error?: string },
  };

  if (!cfg.ready) {
    return {
      ok: false,
      bucket: cfg.bucket,
      publicBaseUrlMode: cfg.publicBaseUrlMode,
      steps,
      message: cfg.issueMessageFa || 'تنظیمات Cloudflare R2 کامل نیست.',
    };
  }

  const probeKey = `nova-sport/store/_probe-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}.png`;
  let uploaded = false;
  try {
    const putRes = await uploadBufferToExactR2Key({
      cfg,
      objectKey: probeKey,
      buffer: PROBE_PNG_1X1,
      detectedMime: 'image/png',
      fetchImpl: doFetch,
    });
    if (!putRes.ok) {
      steps.put = { ok: false, error: putRes.error };
      return {
        ok: false,
        bucket: cfg.bucket,
        publicBaseUrlMode: cfg.publicBaseUrlMode,
        steps,
        message: putRes.message,
      };
    }
    uploaded = true;
    steps.put = { ok: true };

    const headRes = await headObjectInR2({ cfg, objectKey: probeKey, fetchImpl: doFetch });
    steps.head = {
      ok: headRes.ok && headRes.exists,
      exists: headRes.exists,
      contentType: headRes.contentType ?? null,
      cacheControl: headRes.cacheControl ?? null,
    };

    // Public URL reachability check (strictly scoped to configured publicBaseUrl host)
    try {
      const baseParsed = new URL(cfg.publicBaseUrl);
      const targetParsed = new URL(putRes.url);
      const schemeOk =
        targetParsed.protocol === 'https:' ||
        (targetParsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(targetParsed.hostname));
      if (!schemeOk || targetParsed.host !== baseParsed.host) {
        steps.publicGet = { ok: false, error: 'public_url_host_mismatch' };
      } else {
        const gRes = await doFetch(targetParsed.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        });
        steps.publicGet = {
          ok: gRes.ok,
          status: gRes.status,
          contentType: gRes.headers.get('content-type'),
          cacheControl: gRes.headers.get('cache-control'),
        };
      }
    } catch (err) {
      steps.publicGet = {
        ok: false,
        error: err instanceof Error ? err.message.slice(0, 80) : 'public_get_failed',
      };
    }
  } finally {
    if (uploaded) {
      const delRes = await deleteObjectFromR2({ cfg, objectKey: probeKey, fetchImpl: doFetch });
      steps.delete = { ok: delRes.ok, result: delRes.result, error: delRes.error };
    }
  }

  const allOk = steps.put.ok && steps.head.ok && steps.publicGet.ok && steps.delete.ok;
  return {
    ok: allOk,
    bucket: cfg.bucket,
    publicBaseUrlMode: cfg.publicBaseUrlMode,
    steps,
    message: allOk
      ? 'آزمایش واقعی R2 (آپلود، بررسی هدر، دسترسی عمومی و پاک‌سازی تست) با موفقیت انجام شد.'
      : 'بخشی از آزمایش R2 ناموفق بود؛ لطفاً وضعیت هر مرحله و دسترسی‌های Token / آدرس عمومی Bucket را بررسی کنید.',
  };
}

function isAllowedCloudinaryHttpsUrl(raw: string): URL | null {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'https:') return null;
    if (u.hostname !== 'res.cloudinary.com') return null;
    return u;
  } catch {
    return null;
  }
}

/**
 * SSRF-hardened legacy Cloudinary image downloader:
 * - Strictly allows https://res.cloudinary.com only
 * - Manually follows max 2 redirects, re-validating host on every hop
 * - Enforces MAX_MEDIA_BYTES cap while reading
 * - Validates binary magic bytes strictly
 */
export async function downloadSafeCloudinaryImage(params: {
  sourceUrl: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; buffer: Buffer; detectedMime: string }
  | { ok: false; error: string; message: string }
> {
  const doFetch = params.fetchImpl ?? fetch;
  let current = isAllowedCloudinaryHttpsUrl(params.sourceUrl);
  if (!current) {
    return { ok: false, error: 'source_url_not_allowed', message: 'آدرس منبع خارج از دامنه مجاز Cloudinary است.' };
  }

  let res: Response | null = null;
  for (let hop = 0; hop < 3; hop += 1) {
    try {
      res = await doFetch(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'network_error';
      return { ok: false, error: 'cloudinary_fetch_failed', message: `دریافت تصویر از Cloudinary ناموفق بود (${reason.slice(0, 80)}).` };
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location') || '';
      if (!loc) return { ok: false, error: 'invalid_redirect', message: 'پاسخ تغییر مسیر نامعتبر از Cloudinary.' };
      const nextUrl = isAllowedCloudinaryHttpsUrl(new URL(loc, current).toString());
      if (!nextUrl) {
        return { ok: false, error: 'redirect_host_blocked', message: 'تغییر مسیر به دامنه غیرمجاز مسدود شد.' };
      }
      current = nextUrl;
      continue;
    }
    break;
  }

  if (!res || !res.ok) {
    return {
      ok: false,
      error: `cloudinary_http_${res?.status || 0}`,
      message: `دانلود تصویر قدیمی ناموفق بود (HTTP ${res?.status || 0}).`,
    };
  }

  const contentLengthHeader = Number(res.headers.get('content-length') || 0);
  if (Number.isFinite(contentLengthHeader) && contentLengthHeader > MAX_MEDIA_BYTES) {
    return { ok: false, error: 'file_too_large', message: 'حجم تصویر قدیمی بیش از ۵ مگابایت است.' };
  }

  const chunks: Buffer[] = [];
  let total = 0;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_MEDIA_BYTES) {
          await reader.cancel().catch(() => {});
          return { ok: false, error: 'file_too_large', message: 'حجم تصویر قدیمی بیش از ۵ مگابایت است.' };
        }
        chunks.push(Buffer.from(value));
      }
    }
  } else {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > MAX_MEDIA_BYTES) {
      return { ok: false, error: 'file_too_large', message: 'حجم تصویر قدیمی بیش از ۵ مگابایت است.' };
    }
    chunks.push(Buffer.from(ab));
  }

  const buffer = Buffer.concat(chunks);
  const detectedMime = detectStrictImageMime(buffer);
  if (!detectedMime || !ALLOWED_MEDIA_MIME_TYPES.has(detectedMime)) {
    return { ok: false, error: 'invalid_file_type', message: 'محتوای واقعی فایل دانلودشده تصویر معتبر نیست.' };
  }
  return { ok: true, buffer, detectedMime };
}

export interface MigrationManifestEntry {
  ownerType: 'product' | 'category' | 'store';
  ownerId: string;
  legacyUrl: string;
  legacyPublicId: string;
  newR2Url: string;
  newR2PublicId: string;
  reusedExisting: boolean;
}

export interface MigrationBatchDeps {
  cfg: R2Config;
  products: Array<Record<string, unknown>>;
  categories: Array<Record<string, unknown>>;
  storeMain: Record<string, unknown> | null;
  patchDoc: (
    docPath: string,
    fields: Record<string, unknown>,
    serverTimestampFields?: string[]
  ) => Promise<{ ok: boolean; status: number; error?: string }>;
  fetchImpl?: typeof fetch;
  limit?: number;
}

/**
 * Non-destructive, idempotent, bounded batch migrator from legacy Cloudinary -> Cloudflare R2.
 * - NEVER deletes legacy Cloudinary files or URLs
 * - Deduplicates shared source URLs so each image is copied only once
 * - Writes ONLY firestore.rules-allowed keys (no extra keys on imageAssets items)
 * - Returns full legacy<->R2 manifest for rollback safety
 */
export async function executeSafeMigrationBatch(deps: MigrationBatchDeps): Promise<{
  ok: boolean;
  mode: 'batch_copy_keep_source';
  destructive: false;
  r2Ready: boolean;
  remainingLegacyAssetsBefore: number;
  remainingLegacyAssetsAfter: number;
  processedUniqueAssets: number;
  migratedRefs: number;
  reusedObjects: number;
  failed: Array<{ sourceUrl: string; error: string; message: string }>;
  manifest: MigrationManifestEntry[];
}> {
  const plan = buildDryRunMigrationPlan({
    r2Ready: deps.cfg.ready,
    publicBaseUrlMode: deps.cfg.publicBaseUrlMode,
    products: deps.products,
    categories: deps.categories,
    storeMain: deps.storeMain,
  });

  if (!deps.cfg.ready) {
    return {
      ok: false,
      mode: 'batch_copy_keep_source',
      destructive: false,
      r2Ready: false,
      remainingLegacyAssetsBefore: plan.counts.legacyCloudinaryAssets,
      remainingLegacyAssetsAfter: plan.counts.legacyCloudinaryAssets,
      processedUniqueAssets: 0,
      migratedRefs: 0,
      reusedObjects: 0,
      failed: [
        {
          sourceUrl: '',
          error: deps.cfg.issueCode || 'r2_not_configured',
          message: deps.cfg.issueMessageFa || 'تنظیمات Cloudflare R2 در سرور تکمیل نشده است.',
        },
      ],
      manifest: [],
    };
  }

  const maxBatch = Math.max(1, Math.min(10, Math.floor(Number(deps.limit || 5))));
  // Group all plan items by unique sourceUrl so shared images upload once
  const byUrl = new Map<string, MigrationAssetPlanItem[]>();
  for (const item of plan.items) {
    const list = byUrl.get(item.sourceUrl) || [];
    list.push(item);
    byUrl.set(item.sourceUrl, list);
  }

  const batchEntries = [...byUrl.entries()].slice(0, maxBatch);
  const urlMapping = new Map<string, { url: string; publicId: string; reused: boolean }>();
  const failed: Array<{ sourceUrl: string; error: string; message: string }> = [];
  let reusedObjects = 0;

  for (const [sourceUrl, refs] of batchEntries) {
    const primaryRef = refs[0];
    const scopeFolder = primaryRef.ownerType === 'product' ? 'products' : primaryRef.ownerType === 'category' ? 'categories' : 'store';
    const hash = crypto.createHash('sha256').update(primaryRef.sourcePublicId || sourceUrl).digest('hex').slice(0, 16);

    // Check if deterministic key already exists in R2 (idempotency)
    let targetKey = primaryRef.proposedR2Key;
    const preHead = await headObjectInR2({ cfg: deps.cfg, objectKey: targetKey, fetchImpl: deps.fetchImpl });
    if (preHead.ok && preHead.exists) {
      urlMapping.set(sourceUrl, {
        url: buildR2PublicUrl(deps.cfg, targetKey),
        publicId: toR2PublicId(targetKey),
        reused: true,
      });
      reusedObjects += 1;
      continue;
    }

    const dl = await downloadSafeCloudinaryImage({ sourceUrl, fetchImpl: deps.fetchImpl });
    if (!dl.ok) {
      failed.push({ sourceUrl, error: dl.error, message: dl.message });
      continue;
    }

    // Use real detected extension for the final deterministic key
    targetKey = `nova-sport/${scopeFolder}/migrated-${hash}.${extForMime(dl.detectedMime)}`;
    const existingExact =
      targetKey !== primaryRef.proposedR2Key
        ? await headObjectInR2({ cfg: deps.cfg, objectKey: targetKey, fetchImpl: deps.fetchImpl })
        : preHead;

    if (existingExact.ok && existingExact.exists) {
      urlMapping.set(sourceUrl, {
        url: buildR2PublicUrl(deps.cfg, targetKey),
        publicId: toR2PublicId(targetKey),
        reused: true,
      });
      reusedObjects += 1;
      continue;
    }

    const up = await uploadBufferToExactR2Key({
      cfg: deps.cfg,
      objectKey: targetKey,
      buffer: dl.buffer,
      detectedMime: dl.detectedMime,
      fetchImpl: deps.fetchImpl,
    });
    if (!up.ok) {
      failed.push({ sourceUrl, error: up.error, message: up.message });
      continue;
    }

    const postHead = await headObjectInR2({ cfg: deps.cfg, objectKey: targetKey, fetchImpl: deps.fetchImpl });
    if (!postHead.ok || !postHead.exists) {
      failed.push({
        sourceUrl,
        error: 'r2_verify_head_failed',
        message: 'فایل در R2 آپلود شد اما تأیید وجود آن با HEAD ناموفق بود؛ سند دیتابیس تغییر نکرد.',
      });
      continue;
    }

    urlMapping.set(sourceUrl, { url: up.url, publicId: up.publicId, reused: false });
  }

  const manifest: MigrationManifestEntry[] = [];
  let migratedRefs = 0;

  // Apply safe, rules-compliant updates per owning document
  for (const p of deps.products || []) {
    const pid = String(p.id || '').trim();
    if (!pid) continue;
    const rawAssets = Array.isArray(p.imageAssets) ? (p.imageAssets as Array<Record<string, unknown>>) : [];
    const rawImages = Array.isArray(p.images) ? (p.images as unknown[]).map((u) => String(u || '').trim()) : [];
    let changed = false;
    const docEntries: MigrationManifestEntry[] = [];

    const nextAssets = rawAssets.map((a, idx) => {
      const oldUrl = String(a?.url || '').trim();
      const oldPid = String(a?.publicId || '').trim();
      const mapped = urlMapping.get(oldUrl);
      if (mapped && !oldPid.startsWith(R2_PUBLIC_ID_PREFIX)) {
        changed = true;
        docEntries.push({
          ownerType: 'product',
          ownerId: pid,
          legacyUrl: oldUrl,
          legacyPublicId: oldPid,
          newR2Url: mapped.url,
          newR2PublicId: mapped.publicId,
          reusedExisting: mapped.reused,
        });
        return {
          url: mapped.url,
          publicId: mapped.publicId,
          isPrimary: typeof a?.isPrimary === 'boolean' ? a.isPrimary : idx === 0,
        };
      }
      return {
        url: oldUrl,
        publicId: oldPid,
        isPrimary: typeof a?.isPrimary === 'boolean' ? a.isPrimary : idx === 0,
      };
    });

    const nextImages = rawImages.map((oldUrl) => {
      const mapped = urlMapping.get(oldUrl);
      if (mapped) {
        if (rawAssets.length === 0) {
          docEntries.push({
            ownerType: 'product',
            ownerId: pid,
            legacyUrl: oldUrl,
            legacyPublicId: '',
            newR2Url: mapped.url,
            newR2PublicId: mapped.publicId,
            reusedExisting: mapped.reused,
          });
        }
        changed = true;
        return mapped.url;
      }
      return oldUrl;
    });

    if (!changed) continue;
    const fields: Record<string, unknown> = { images: nextImages };
    if (rawAssets.length > 0) fields.imageAssets = nextAssets;
    const patchRes = await deps.patchDoc(`products/${encodeURIComponent(pid)}`, fields, ['updatedAt']);
    if (patchRes.ok) {
      migratedRefs += docEntries.length;
      manifest.push(...docEntries);
    } else {
      failed.push({
        sourceUrl: `firestore:products/${pid}`,
        error: patchRes.error || `patch_http_${patchRes.status}`,
        message: `به‌روزرسانی سند محصول ${pid} در Firestore ناموفق بود (نسخه قبلی حفظ شد).`,
      });
    }
  }

  for (const c of deps.categories || []) {
    const cid = String(c.id || '').trim();
    const oldUrl = String(c.image || '').trim();
    const oldPid = String(c.imagePublicId || '').trim();
    const mapped = cid && oldUrl ? urlMapping.get(oldUrl) : undefined;
    if (!mapped || oldPid.startsWith(R2_PUBLIC_ID_PREFIX)) continue;

    const patchRes = await deps.patchDoc(
      `categories/${encodeURIComponent(cid)}`,
      { image: mapped.url, imagePublicId: mapped.publicId },
      ['updatedAt']
    );
    if (patchRes.ok) {
      migratedRefs += 1;
      manifest.push({
        ownerType: 'category',
        ownerId: cid,
        legacyUrl: oldUrl,
        legacyPublicId: oldPid,
        newR2Url: mapped.url,
        newR2PublicId: mapped.publicId,
        reusedExisting: mapped.reused,
      });
    } else {
      failed.push({
        sourceUrl: `firestore:categories/${cid}`,
        error: patchRes.error || `patch_http_${patchRes.status}`,
        message: `به‌روزرسانی تصویر دسته‌بندی ${cid} ناموفق بود.`,
      });
    }
  }

  if (deps.storeMain?.heroImage) {
    const oldUrl = String(deps.storeMain.heroImage || '').trim();
    const oldPid = String(deps.storeMain.heroImagePublicId || '').trim();
    const mapped = urlMapping.get(oldUrl);
    if (mapped && !oldPid.startsWith(R2_PUBLIC_ID_PREFIX)) {
      const patchRes = await deps.patchDoc(
        'storeSettings/main',
        { heroImage: mapped.url, heroImagePublicId: mapped.publicId },
        ['updatedAt']
      );
      if (patchRes.ok) {
        migratedRefs += 1;
        manifest.push({
          ownerType: 'store',
          ownerId: 'main',
          legacyUrl: oldUrl,
          legacyPublicId: oldPid,
          newR2Url: mapped.url,
          newR2PublicId: mapped.publicId,
          reusedExisting: mapped.reused,
        });
      } else {
        failed.push({
          sourceUrl: 'firestore:storeSettings/main',
          error: patchRes.error || `patch_http_${patchRes.status}`,
          message: 'به‌روزرسانی تصویر کاور فروشگاه ناموفق بود.',
        });
      }
    }
  }

  return {
    ok: failed.length === 0,
    mode: 'batch_copy_keep_source',
    destructive: false,
    r2Ready: true,
    remainingLegacyAssetsBefore: plan.counts.legacyCloudinaryAssets,
    remainingLegacyAssetsAfter: Math.max(0, plan.counts.legacyCloudinaryAssets - migratedRefs),
    processedUniqueAssets: urlMapping.size,
    migratedRefs,
    reusedObjects,
    failed,
    manifest,
  };
}
