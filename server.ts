import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAdminCustomerLinkedMessage,
  buildAdminReceiptReceivedCaption,
  buildAdminReceiptReviewKeyboard,
  buildAdminSlaAlertMessage,
  buildAdminSystemErrorMessage,
  buildCaption,
  buildCustomerPaymentConfirmedMessage,
  buildCustomerPaymentDetailsMessage,
  buildCustomerPendingApprovalMessage,
  buildCustomerReceiptReceivedMessage,
  buildCustomerReceiptRejectedMessage,
  buildCustomerRequestRejectedMessage,
  buildCustomerShippedMessage,
  esc,
  resolveCarrierTrackingUrl,
  sendTelegram,
  SHIPPING_FA,
  type TelegramUpdate,
  tgAnswerCallbackQuery,
  tgDeleteWebhook,
  tgDownloadFile,
  tgEditMessageReplyMarkup,
  tgGetChatMember,
  tgGetMe,
  tgGetUpdates,
  tgGetWebhookInfo,
  tgSendPhotoBuffer,
  tgSendText,
  tgSetWebhook,
} from './server/telegram.ts';
import {
  allowsBankCardDispatch,
  allowsReceiptUpload,
  isCancelledOrRejectedStatus,
  isOrderReservationExpired,
  normalizeOrderStatus,
} from './server/orderState.ts';
import {
  createGeminiReceiptOcrAdapter,
  evaluatePaymentProof,
  PENDING_VERIFICATION_STATUS,
  validateAndDecodeReceiptImage,
  type ExistingReceiptRecord,
  type ReceiptHistoryLookup,
} from './server/paymentProof.ts';
import {
  deliverCustomerPaymentRequest,
  hashTelegramLinkToken,
  mapTelegramErrorToPersian,
  summarizeOrderPaymentLogs,
  validateTelegramLinkAttempt,
  type OrderPaymentNotificationStatus,
} from './server/telegramCustomerFlow.ts';
import {
  createOrderTelegramDeepLink,
  dispatchAdminOrderNotification,
  executeApproveOrderRequest,
  executeApprovePaymentRequest,
  executeRejectOrderRequest,
  executeRejectPaymentRequest,
  executeUpdateOrderStatus,
  inspectCommitTokenClaims,
  loadOrderTelegramItems,
  runApproveOrderDiagnostic,
  validateAdminDocForRules,
  type OrderWorkflowDeps,
} from './server/orderWorkflow.ts';
import { recommendSizeWithAiAndFallback } from './server/sizeRecommender.ts';
import { executeDeleteProduct } from './server/productDelete.ts';
import {
  evaluateAdminDeactivationPolicy,
  isActiveAdminEntry,
  isValidAdminEmail,
  isValidAdminUid,
  STARTER_TIER_ADMIN_MGMT_MESSAGE,
  type AdminEntrySummary,
} from './server/adminsPolicy.ts';
import {
  assertPublicMediaScope,
  buildDryRunMigrationPlan,
  deleteObjectFromR2,
  detectStrictImageMime,
  executeSafeMigrationBatch,
  getPrimaryStorageProvider,
  getR2Config,
  parseMediaIdentifier,
  uploadBufferToR2,
  verifyR2Connectivity,
} from './server/mediaStorage.ts';
import {
  buildAdminActionUrl,
  consumeTelegramActionToken,
  createTelegramActionToken,
  inspectTelegramActionToken,
  type TelegramAdminAction,
} from './server/telegramActionLinks.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Load Firebase project/database config (non-secret public client config)
const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8')) as {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId: string;
};

const PROJECT_ID = firebaseConfig.projectId;
const FIREBASE_API_KEY = firebaseConfig.apiKey;
const DATABASE_ID = firebaseConfig.firestoreDatabaseId || '(default)';
const FIRESTORE_BASE =
  `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(PROJECT_ID)}` +
  `/databases/${encodeURIComponent(DATABASE_ID)}/documents`;

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
]);
// مرورگرها و گوشی‌های مختلف گاهی JPEG معتبر را با image/jpg یا image/pjpeg ارسال می‌کنند؛
// نوع واقعی فایل همیشه با Magic Bytes باینری بررسی می‌شود.
const ALLOWED_DECLARED_MIME_TYPES = new Set([
  ...ALLOWED_MIME_TYPES,
  'image/jpg',
  'image/pjpeg',
]);
const ALLOWED_SCOPES = new Set(['products', 'categories', 'store']);
const VALID_CLOUDINARY_PUBLIC_ID_RE = /^nova-sport\/(products|categories|store)\/[a-zA-Z0-9_.\-]+$/;

// -----------------------------------------------------------------------------
// In-Memory Rate Limiters
// -----------------------------------------------------------------------------
interface RateBucket {
  count: number;
  resetAt: number;
}

function createRateLimiter(maxAttempts: number, windowMs: number) {
  const buckets = new Map<string, RateBucket>();
  return {
    check(key: string): { allowed: boolean; retryAfterSec: number } {
      const now = Date.now();
      const b = buckets.get(key);
      if (!b || b.resetAt <= now) {
        return { allowed: true, retryAfterSec: 0 };
      }
      if (b.count >= maxAttempts) {
        return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((b.resetAt - now) / 1000)) };
      }
      return { allowed: true, retryAfterSec: 0 };
    },
    hit(key: string): { allowed: boolean; remaining: number; retryAfterSec: number } {
      const now = Date.now();
      let b = buckets.get(key);
      if (!b || b.resetAt <= now) {
        b = { count: 0, resetAt: now + windowMs };
      }
      b.count += 1;
      buckets.set(key, b);
      if (b.count >= maxAttempts) {
        return {
          allowed: false,
          remaining: 0,
          retryAfterSec: Math.max(1, Math.ceil((b.resetAt - now) / 1000)),
        };
      }
      return {
        allowed: true,
        remaining: Math.max(0, maxAttempts - b.count),
        retryAfterSec: 0,
      };
    },
    reset(key: string): void {
      buckets.delete(key);
    },
  };
}

// 5 failed admin login attempts in 10 minutes -> temporary IP lockout
const adminLoginLimiter = createRateLimiter(5, 10 * 60 * 1000);
// Order tracking: 12 requests / 10 min per IP, 5 failed lookups / 10 min per IP
const trackReqLimiter = createRateLimiter(12, 10 * 60 * 1000);
const trackFailLimiter = createRateLimiter(5, 10 * 60 * 1000);
// Discount validation: 15 checks / 10 min per IP
const discountCheckLimiter = createRateLimiter(15, 10 * 60 * 1000);
// Size request Telegram notify: 8 requests / 10 min per IP
const sizeNotifyLimiter = createRateLimiter(8, 10 * 60 * 1000);
// Telegram webhook per-user rate limit: 20 messages / 2 min
const telegramUserLimiter = createRateLimiter(20, 2 * 60 * 1000);
// Customer payment deep link creation: 12 requests / 10 min per IP
const paymentLinkLimiter = createRateLimiter(12, 10 * 60 * 1000);
// Admin manual payment-request resend: 3 attempts / min per order
const adminResendLimiter = createRateLimiter(3, 60 * 1000);
// Server-authoritative guest checkout fallback: 10 requests / 10 min per IP
const guestOrderLimiter = createRateLimiter(10, 10 * 60 * 1000);
// AI size recommendation endpoint: 25 requests / 10 min per IP
const sizeRecommendLimiter = createRateLimiter(25, 10 * 60 * 1000);

// Ephemeral in-memory dedup & in-flight guards (in addition to Firestore telegramLogs / telegramUpdates)
const recentEventIds = new Map<string, number>();
const inFlightTelegramEvents = new Set<string>();
const inFlightWebhookUpdates = new Set<number>();
const inFlightOrderLocks = new Set<string>();

function isRecentEvent(eventId: string): boolean {
  const now = Date.now();
  for (const [k, exp] of recentEventIds.entries()) {
    if (exp <= now) recentEventIds.delete(k);
  }
  return recentEventIds.has(eventId);
}

function markEventSent(eventId: string, ttlMs = 30 * 60 * 1000): void {
  recentEventIds.set(eventId, Date.now() + ttlMs);
}

// -----------------------------------------------------------------------------
// Password-Only Admin Session Management (HttpOnly Cookie + In-Memory Header Fallback)
// -----------------------------------------------------------------------------
const ADMIN_SESSION_COOKIE = 'nova_admin_session';
const ADMIN_SESSION_HEADER = 'x-admin-session';
const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

type FirestoreAuthStatus =
  | 'ready'
  | 'credentials_missing'
  | 'email_password_disabled'
  | 'invalid_credentials'
  | 'not_in_admins_collection'
  | 'error';

interface AdminSessionRecord {
  jti: string;
  createdAt: number;
  expiresAt: number;
  authMethod?: 'firebase_client' | 'password_legacy';
  adminRole?: string;
  adminEmail?: string;
  firebaseIdToken: string;
  firebaseRefreshToken: string;
  firebaseUid: string;
  firebaseTokenExp: number;
  firestoreAuthStatus: FirestoreAuthStatus;
  firebaseErrorCode?: string | null;
  adminDocStatus?: number | null;
  lastFirestoreRetryAt?: number;
}

const adminSessions = new Map<string, AdminSessionRecord>();

function pruneExpiredSessions(): void {
  const now = Date.now();
  for (const [jti, rec] of adminSessions.entries()) {
    if (rec.expiresAt <= now) {
      adminSessions.delete(jti);
    }
  }
}

function getAdminLoginPassword(): string {
  const primary = String(process.env.ADMIN_LOGIN_PASSWORD || '').trim();
  const fallback = String(process.env.ADMIN_PANEL_PASSCODE || '').trim();
  const pass = primary || fallback;
  if (!pass || pass === 'DANNER2010') return '';
  return pass;
}

function getAdminSessionSigningSecret(): string {
  const envSecret = String(process.env.ADMIN_SESSION_SECRET || '').trim();
  const base = envSecret || EPHEMERAL_SESSION_SECRET;
  const pass = getAdminLoginPassword();
  return crypto.createHash('sha256').update(`${base}:${pass}`).digest('hex');
}

function timingSafeCompareStrings(input: string, expected: string): boolean {
  const h1 = crypto.createHash('sha256').update(input, 'utf8').digest();
  const h2 = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(h1, h2);
}

function signAdminSessionToken(jti: string, expiresAt: number): string {
  const payload = Buffer.from(JSON.stringify({ jti, exp: expiresAt })).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getAdminSessionSigningSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

const GUEST_ORDER_TOKEN_HEADER = 'x-guest-order-token';
const GUEST_ORDER_TOKEN_TTL_MS = 30 * 60 * 1000; // 30 minutes, strictly bound to a single orderId

function deriveGuestOrderUid(orderId: string): string {
  return `guest_${crypto
    .createHash('sha256')
    .update(`${orderId}:${getAdminSessionSigningSecret()}`)
    .digest('hex')
    .slice(0, 24)}`;
}

function signGuestOrderToken(orderId: string): string {
  const exp = Date.now() + GUEST_ORDER_TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ oid: orderId, exp })).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getAdminSessionSigningSecret())
    .update(`guest-order:${payload}`)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyGuestOrderToken(token: string, expectedOrderId: string): boolean {
  if (!token || !expectedOrderId) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadSeg, sigSeg] = parts;
  if (!payloadSeg || !sigSeg) return false;
  const expectedSig = crypto
    .createHmac('sha256', getAdminSessionSigningSecret())
    .update(`guest-order:${payloadSeg}`)
    .digest('base64url');
  if (!timingSafeCompareStrings(sigSeg, expectedSig)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payloadSeg, 'base64url').toString('utf8')) as {
      oid?: unknown;
      exp?: unknown;
    };
    if (typeof parsed.oid !== 'string' || parsed.oid !== expectedOrderId) return false;
    if (typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) return false;
    return true;
  } catch {
    return false;
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function extractAdminSessionTokenWithTransport(req: express.Request): {
  token: string;
  transport: 'cookie' | 'header' | 'none';
} {
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[ADMIN_SESSION_COOKIE];
  if (cookieToken) {
    return { token: cookieToken, transport: 'cookie' };
  }
  const headerToken = String(req.headers[ADMIN_SESSION_HEADER] || '').trim();
  if (headerToken && isSameOriginRequest(req)) {
    return { token: headerToken, transport: 'header' };
  }
  return { token: '', transport: 'none' };
}

function getValidAdminSessionFromReq(req: express.Request): AdminSessionRecord | null {
  pruneExpiredSessions();

  const { token: rawToken } = extractAdminSessionTokenWithTransport(req);
  if (!rawToken) return null;

  const parts = rawToken.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;

  const expectedSig = crypto
    .createHmac('sha256', getAdminSessionSigningSecret())
    .update(payload)
    .digest('base64url');

  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      jti?: string;
      exp?: number;
    };
    if (!parsed.jti || !parsed.exp || parsed.exp <= Date.now()) {
      return null;
    }
    const record = adminSessions.get(parsed.jti);
    if (!record || record.expiresAt <= Date.now()) {
      adminSessions.delete(parsed.jti);
      return null;
    }
    if (record.authMethod !== 'firebase_client' && !getAdminLoginPassword()) {
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

function isSecureRequest(req: express.Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function setAdminSessionCookie(req: express.Request, res: express.Response, token: string): void {
  const maxAgeSec = Math.floor(ADMIN_SESSION_TTL_MS / 1000);
  const parts = [
    `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearAdminSessionCookie(req: express.Request, res: express.Response): void {
  const parts = [
    `${ADMIN_SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function getClientIp(req: express.Request): string {
  return String(req.ip || req.socket.remoteAddress || 'unknown').slice(0, 80);
}

// -----------------------------------------------------------------------------
// CSRF / Same-Origin Protection
// -----------------------------------------------------------------------------
function sanitizeHostHeader(raw: string): string {
  const candidate = String(raw || '').split(',')[0].trim().toLowerCase();
  if (!candidate || candidate.length > 253) return '';
  return /^[a-z0-9.-]+(?::\d{1,5})?$/.test(candidate) ? candidate : '';
}

function getExpectedHost(req: express.Request): string {
  const fwd = sanitizeHostHeader(String(req.headers['x-forwarded-host'] || ''));
  const direct = sanitizeHostHeader(String(req.headers.host || ''));
  return fwd || direct;
}

function getRequestOrigin(req: express.Request): string {
  const host = getExpectedHost(req);
  if (!host) return `http://127.0.0.1:${PORT}`;
  const proto = isSecureRequest(req) ? 'https' : 'http';
  return `${proto}://${host}`;
}

function getConfiguredPublicSiteUrl(): { origin: string; host: string } | null {
  const raw = String(process.env.PUBLIC_SITE_URL || '').trim().replace(/^["']|["']$/g, '').replace(/\/+$/, '');
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return {
      origin: parsed.origin,
      host: parsed.host.toLowerCase(),
    };
  } catch {
    return null;
  }
}

function getSeoBaseUrl(req: express.Request): string {
  return getConfiguredPublicSiteUrl()?.origin || getRequestOrigin(req);
}

function getTrustedAdminLinkOrigin(): string {
  const configured = getConfiguredPublicSiteUrl()?.origin;
  if (configured) return configured;
  const appUrl = String(process.env.APP_URL || '').trim().replace(/^["']|["']$/g, '').replace(/\/+$/, '');
  if (appUrl) {
    try {
      const parsed = new URL(appUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
    } catch {
      // ignore invalid APP_URL
    }
  }
  return '';
}

function createAdminActionUrlFor(
  orderId: string,
  action: TelegramAdminAction,
  originOverride?: string
): string {
  const origin = originOverride || getTrustedAdminLinkOrigin();
  if (!origin) return '';
  try {
    const created = createTelegramActionToken({ orderId, action });
    return buildAdminActionUrl(origin, created.token);
  } catch {
    return '';
  }
}

function createAdminActionUrlsForOrder(
  orderId: string,
  kind: 'order' | 'payment' = 'order'
): { approveUrl?: string; rejectUrl?: string } | undefined {
  const origin = getTrustedAdminLinkOrigin();
  if (!origin) return undefined;
  const approveUrl = createAdminActionUrlFor(
    orderId,
    kind === 'payment' ? 'approve_payment' : 'approve_order',
    origin
  );
  const rejectUrl = createAdminActionUrlFor(
    orderId,
    kind === 'payment' ? 'reject_payment' : 'reject_order',
    origin
  );
  if (!approveUrl && !rejectUrl) return undefined;
  return {
    ...(approveUrl ? { approveUrl } : {}),
    ...(rejectUrl ? { rejectUrl } : {}),
  };
}

function isSameOriginRequest(req: express.Request): boolean {
  const expectedHost = getExpectedHost(req);
  if (!expectedHost) return false;
  const publicHost = getConfiguredPublicSiteUrl()?.host || '';
  const matchesAllowedHost = (candidate: string) =>
    candidate === expectedHost || (Boolean(publicHost) && candidate === publicHost);

  const origin = String(req.headers.origin || '').trim();
  if (origin) {
    try {
      if (!matchesAllowedHost(new URL(origin).host.toLowerCase())) return false;
    } catch {
      return false;
    }
  }

  const referer = String(req.headers.referer || '').trim();
  if (!origin && referer) {
    try {
      if (!matchesAllowedHost(new URL(referer).host.toLowerCase())) return false;
    } catch {
      return false;
    }
  }

  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return false;
  }

  return true;
}

function requireCsrfProtection(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  if (!isSameOriginRequest(req)) {
    res.status(403).json({
      ok: false,
      error: 'csrf_origin_mismatch',
      message: 'درخواست نامعتبر است (عدم تطابق مبدأ امنیتی).',
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const hasOrigin = Boolean(String(req.headers.origin || '').trim());
    const hasXrw = String(req.headers['x-requested-with'] || '').trim().toLowerCase() === 'xmlhttprequest';
    if (!hasOrigin && !hasXrw) {
      res.status(403).json({
        ok: false,
        error: 'csrf_header_required',
        message: 'هدر امنیتی درخواست ارسال نشده است.',
      });
      return;
    }
  }

  next();
}

// -----------------------------------------------------------------------------
// Firebase ID Token Verification (Pure RS256 public key check for Anonymous Customer Orders)
// -----------------------------------------------------------------------------
let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (now < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const res = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!res.ok) {
    throw new Error('Failed to fetch Firebase public signing certificates');
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedCerts = (await res.json()) as Record<string, string>;
  certsExpiresAt = now + Math.max(60, maxAgeSec) * 1000;
  return cachedCerts;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('invalid_token_format');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error('invalid_token_format');
  }
}

function base64UrlToBuffer(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

interface VerifiedFirebaseUser {
  uid: string;
  isAnonymous: boolean;
  provider: string;
  token: string;
}

async function verifyFirebaseIdToken(token: string): Promise<VerifiedFirebaseUser> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('invalid_token_format');
  }
  const [headerSeg, payloadSeg, sigSeg] = parts;
  const header = decodeBase64UrlJson(headerSeg);
  const payload = decodeBase64UrlJson(payloadSeg);

  if (header.alg !== 'RS256' || typeof header.kid !== 'string') {
    throw new Error('invalid_token_header');
  }

  const certs = await getFirebasePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error('unknown_signing_key');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerSeg}.${payloadSeg}`);
  verifier.end();
  const validSig = verifier.verify(certPem, base64UrlToBuffer(sigSeg));
  if (!validSig) {
    throw new Error('invalid_token_signature');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIss = `https://securetoken.google.com/${PROJECT_ID}`;
  const sub = typeof payload.sub === 'string' ? payload.sub : '';
  const firebaseClaim = (payload.firebase || {}) as { sign_in_provider?: string };
  const provider = String(firebaseClaim.sign_in_provider || '');
  const isAnonymous = provider === 'anonymous';
  const exp = typeof payload.exp === 'number' ? payload.exp : 0;
  const iat = typeof payload.iat === 'number' ? payload.iat : 0;

  if (payload.aud !== PROJECT_ID || payload.iss !== expectedIss) {
    throw new Error('invalid_token_audience');
  }
  if (!sub || !/^[a-zA-Z0-9_\-]{1,128}$/.test(sub)) {
    throw new Error('invalid_token_subject');
  }
  if (exp <= nowSec || iat > nowSec + 300) {
    throw new Error('token_expired');
  }
  if (!isAnonymous && provider !== 'password') {
    throw new Error('unsupported_auth_provider');
  }

  return { uid: sub, isAnonymous, provider, token };
}

// -----------------------------------------------------------------------------
// Firestore REST Value Decoding Helpers
// -----------------------------------------------------------------------------
function decodeFsValue(val: Record<string, unknown> | undefined): unknown {
  if (!val || typeof val !== 'object') return null;
  if ('stringValue' in val) return String(val.stringValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    const arr = (val.arrayValue as { values?: Array<Record<string, unknown>> })?.values || [];
    return arr.map((v) => decodeFsValue(v));
  }
  if ('mapValue' in val) {
    const fields = (val.mapValue as { fields?: Record<string, Record<string, unknown>> })?.fields || {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFsValue(v);
    }
    return out;
  }
  return null;
}

function decodeFsDoc(docJson: { name?: string; fields?: Record<string, Record<string, unknown>> }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (docJson.name) {
    out.id = docJson.name.split('/').pop() || '';
  }
  for (const [k, v] of Object.entries(docJson.fields || {})) {
    out[k] = decodeFsValue(v);
  }
  return out;
}

interface FsTimestampBox {
  __fsTimestamp: string;
}

function fsTimestamp(dateOrIso?: Date | string): FsTimestampBox {
  const iso =
    dateOrIso instanceof Date
      ? dateOrIso.toISOString()
      : typeof dateOrIso === 'string' && dateOrIso
        ? new Date(dateOrIso).toISOString()
        : new Date().toISOString();
  return { __fsTimestamp: iso };
}

function encodeFsValue(val: unknown): Record<string, unknown> {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'object' && '__fsTimestamp' in (val as Record<string, unknown>)) {
    return { timestampValue: String((val as FsTimestampBox).__fsTimestamp) };
  }
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => encodeFsValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = encodeFsValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function encodeFsFields(obj: Record<string, unknown>): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = encodeFsValue(v);
    }
  }
  return fields;
}

async function firestoreRestGet(
  docPath: string,
  bearerToken?: string
): Promise<{ status: number; data: Record<string, unknown> | null; errorMessage?: string }> {
  const cleanPath = docPath.replace(/^\/+/, '');
  const headers: Record<string, string> = {};
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }
  const res = await fetch(`${FIRESTORE_BASE}/${cleanPath}`, { headers, signal: AbortSignal.timeout(12_000) });
  if (res.status === 404) return { status: 404, data: null };
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    return { status: res.status, data: null, errorMessage: errBody.slice(0, 300) };
  }
  const json = (await res.json()) as { name?: string; fields?: Record<string, Record<string, unknown>> };
  return { status: 200, data: decodeFsDoc(json) };
}

async function firestoreRestGetWithMeta(
  docPath: string,
  bearerToken?: string
): Promise<{
  status: number;
  data: Record<string, unknown> | null;
  rawFields?: Record<string, Record<string, unknown>>;
  updateTime?: string;
  errorMessage?: string;
}> {
  const cleanPath = docPath.replace(/^\/+/, '');
  const headers: Record<string, string> = {};
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }
  const res = await fetch(`${FIRESTORE_BASE}/${cleanPath}`, { headers, signal: AbortSignal.timeout(12_000) });
  if (res.status === 404) return { status: 404, data: null };
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    return { status: res.status, data: null, errorMessage: errBody.slice(0, 300) };
  }
  const json = (await res.json()) as {
    name?: string;
    updateTime?: string;
    fields?: Record<string, Record<string, unknown>>;
  };
  return { status: 200, data: decodeFsDoc(json), rawFields: json.fields || {}, updateTime: json.updateTime };
}

async function firestoreRestCommit(
  writes: Array<Record<string, unknown>>,
  bearerToken: string,
  traceId?: string
): Promise<{ ok: boolean; status: number; conflict?: boolean; error?: string; errorStatus?: string }> {
  const traceTag = traceId ? `trace=${traceId} ` : '';
  try {
    const res = await fetch(`${FIRESTORE_BASE}:commit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify({ writes }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return { ok: true, status: 200 };
    const errText = await res.text().catch(() => '');
    let errorStatus = '';
    let errorMsg = '';
    try {
      const parsed = JSON.parse(errText) as { error?: { status?: string; message?: string } };
      errorStatus = String(parsed?.error?.status || '').slice(0, 64);
      errorMsg = String(parsed?.error?.message || '').slice(0, 260);
    } catch {
      errorMsg = errText.slice(0, 260);
    }
    const conflict =
      (res.status === 400 || res.status === 409) &&
      (errorStatus === 'FAILED_PRECONDITION' ||
        errorStatus === 'ABORTED' ||
        errorStatus === 'ALREADY_EXISTS' ||
        errText.includes('FAILED_PRECONDITION') ||
        errText.includes('ABORTED') ||
        errText.includes('ALREADY_EXISTS'));
    console.error(
      `[firestoreRestCommit] failed: ${traceTag}db=${DATABASE_ID} method=POST:commit http=${res.status} status=${errorStatus || 'UNKNOWN'} conflict=${conflict} writes=${writes.length} msg=${JSON.stringify(errorMsg)}`
    );
    return {
      ok: false,
      status: res.status,
      conflict,
      errorStatus: errorStatus || undefined,
      error: (errorMsg || errText).slice(0, 350),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'network_error';
    console.error(
      `[firestoreRestCommit] network error: ${traceTag}db=${DATABASE_ID} method=POST:commit writes=${writes.length} msg=${JSON.stringify(message)}`
    );
    return { ok: false, status: 0, errorStatus: 'NETWORK_ERROR', error: message };
  }
}

async function firestoreRestCreate(
  docPath: string,
  fieldsObj: Record<string, unknown>,
  bearerToken: string,
  serverTimestampFields: string[] = []
): Promise<{ ok: boolean; status: number; duplicate?: boolean; error?: string }> {
  const cleanPath = docPath.replace(/^\/+/, '');
  const body = {
    writes: [
      {
        update: {
          name: `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/${cleanPath}`,
          fields: encodeFsFields(fieldsObj),
        },
        ...(serverTimestampFields.length > 0
          ? {
              updateTransforms: serverTimestampFields.map((fieldPath) => ({
                fieldPath,
                setToServerValue: 'REQUEST_TIME',
              })),
            }
          : {}),
        currentDocument: { exists: false },
      },
    ],
  };
  try {
    const res = await fetch(`${FIRESTORE_BASE}:commit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
    if (res.ok) return { ok: true, status: 200 };
    const errText = await res.text().catch(() => '');
    if (
      (res.status === 400 || res.status === 409) &&
      (errText.includes('ALREADY_EXISTS') || errText.includes('FAILED_PRECONDITION'))
    ) {
      return { ok: false, status: res.status, duplicate: true, error: 'already_exists' };
    }
    return { ok: false, status: res.status, error: errText.slice(0, 300) };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : 'network_error' };
  }
}

async function firestoreRestSet(
  docPath: string,
  fieldsObj: Record<string, unknown>,
  bearerToken: string,
  serverTimestampFields: string[] = []
): Promise<{ ok: boolean; status: number; error?: string }> {
  const cleanPath = docPath.replace(/^\/+/, '');
  const body = {
    writes: [
      {
        update: {
          name: `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/${cleanPath}`,
          fields: encodeFsFields(fieldsObj),
        },
        ...(serverTimestampFields.length > 0
          ? {
              updateTransforms: serverTimestampFields.map((fieldPath) => ({
                fieldPath,
                setToServerValue: 'REQUEST_TIME',
              })),
            }
          : {}),
      },
    ],
  };
  try {
    const res = await fetch(`${FIRESTORE_BASE}:commit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
    if (res.ok) return { ok: true, status: 200 };
    const errText = await res.text().catch(() => '');
    return { ok: false, status: res.status, error: errText.slice(0, 300) };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : 'network_error' };
  }
}

async function firestoreRestPatch(
  docPath: string,
  fieldsObj: Record<string, unknown>,
  bearerToken: string,
  serverTimestampFields: string[] = []
): Promise<{ ok: boolean; status: number; error?: string }> {
  const cleanPath = docPath.replace(/^\/+/, '');
  const fieldPaths = Object.keys(fieldsObj).filter((k) => fieldsObj[k] !== undefined);
  const body = {
    writes: [
      {
        update: {
          name: `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/${cleanPath}`,
          fields: encodeFsFields(fieldsObj),
        },
        updateMask: { fieldPaths },
        ...(serverTimestampFields.length > 0
          ? {
              updateTransforms: serverTimestampFields.map((fieldPath) => ({
                fieldPath,
                setToServerValue: 'REQUEST_TIME',
              })),
            }
          : {}),
        currentDocument: { exists: true },
      },
    ],
  };
  try {
    const res = await fetch(`${FIRESTORE_BASE}:commit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
    if (res.ok) return { ok: true, status: 200 };
    const errText = await res.text().catch(() => '');
    return { ok: false, status: res.status, error: errText.slice(0, 300) };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : 'network_error' };
  }
}

async function firestoreRestDelete(
  docPath: string,
  bearerToken: string
): Promise<{ ok: boolean; status: number; error?: string }> {
  const cleanPath = docPath.replace(/^\/+/, '');
  try {
    const res = await fetch(`${FIRESTORE_BASE}/${cleanPath}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${bearerToken}` },
      signal: AbortSignal.timeout(12_000),
    });
    if (res.ok || res.status === 404) return { ok: true, status: res.status };
    const errText = await res.text().catch(() => '');
    return { ok: false, status: res.status, error: errText.slice(0, 300) };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : 'network_error' };
  }
}

async function firestoreRestListDocs(
  collectionPath: string,
  bearerToken: string,
  pageSize = 200,
  maxPages = 5
): Promise<{ ok: boolean; status: number; docs: Array<Record<string, unknown>>; error?: string; errorStatus?: string }> {
  const segments = collectionPath.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  if (segments.length === 0 || segments.length % 2 === 0) {
    return {
      ok: false,
      status: 400,
      docs: [],
      errorStatus: 'INVALID_ARGUMENT',
      error: 'Invalid collection path for Firestore query.',
    };
  }
  const collectionId = segments[segments.length - 1];
  const parentDocPath = segments.slice(0, -1).map(encodeURIComponent).join('/');
  const queryUrl = parentDocPath ? `${FIRESTORE_BASE}/${parentDocPath}:runQuery` : `${FIRESTORE_BASE}:runQuery`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }
  const safeLimit = Math.min(1000, Math.max(1, Math.floor(pageSize) * Math.max(1, Math.floor(maxPages))));

  try {
    // Use POST :runQuery instead of GET /documents/{col}: Firestore REST v1 rejects
    // listDocuments (GET) with 403 PERMISSION_DENIED under rules_version='2' allow list rules
    // that evaluate isAdmin()/resource.data, while structured :runQuery succeeds with 200 OK.
    const res = await fetch(queryUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId }],
          limit: safeLimit,
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) return { ok: true, status: 200, docs: [] };
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let errorStatus = '';
      let errorMsg = '';
      try {
        const parsed = JSON.parse(errText) as { error?: { status?: string; message?: string } };
        errorStatus = String(parsed?.error?.status || '').slice(0, 64);
        errorMsg = String(parsed?.error?.message || '').slice(0, 260);
      } catch {
        errorMsg = errText.slice(0, 260);
      }
      return {
        ok: false,
        status: res.status,
        docs: [],
        errorStatus: errorStatus || undefined,
        error: (errorMsg || errText).slice(0, 300),
      };
    }
    const rows = (await res.json()) as Array<{
      document?: { name?: string; fields?: Record<string, Record<string, unknown>> };
    }>;
    const allDocs = (Array.isArray(rows) ? rows : [])
      .filter((r) => Boolean(r?.document))
      .map((r) => decodeFsDoc(r.document!));
    return { ok: true, status: 200, docs: allDocs };
  } catch (err) {
    return { ok: false, status: 0, docs: [], errorStatus: 'NETWORK_ERROR', error: err instanceof Error ? err.message : 'network_error' };
  }
}

async function firestoreRestQuery(
  collectionId: string,
  filters: Array<{ field: string; op: 'EQUAL' | 'NOT_EQUAL' | 'GREATER_THAN' | 'LESS_THAN'; value: unknown }>,
  bearerToken: string,
  limit = 100,
  parentDocPath = ''
): Promise<{ ok: boolean; status: number; docs: Array<Record<string, unknown>>; error?: string }> {
  const structuredQuery: Record<string, unknown> = {
    from: [{ collectionId }],
    limit,
  };
  if (filters.length === 1) {
    structuredQuery.where = {
      fieldFilter: {
        field: { fieldPath: filters[0].field },
        op: filters[0].op,
        value: encodeFsValue(filters[0].value),
      },
    };
  } else if (filters.length > 1) {
    structuredQuery.where = {
      compositeFilter: {
        op: 'AND',
        filters: filters.map((f) => ({
          fieldFilter: {
            field: { fieldPath: f.field },
            op: f.op,
            value: encodeFsValue(f.value),
          },
        })),
      },
    };
  }

  const cleanParent = parentDocPath.replace(/^\/+|\/+$/g, '');
  const queryUrl = cleanParent ? `${FIRESTORE_BASE}/${cleanParent}:runQuery` : `${FIRESTORE_BASE}:runQuery`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }

  try {
    const res = await fetch(queryUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ structuredQuery }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { ok: false, status: res.status, docs: [], error: errText.slice(0, 300) };
    }
    const rows = (await res.json()) as Array<{
      document?: { name?: string; fields?: Record<string, Record<string, unknown>> };
    }>;
    const docs = rows
      .filter((r) => Boolean(r.document))
      .map((r) => decodeFsDoc(r.document!));
    return { ok: true, status: 200, docs };
  } catch (err) {
    return { ok: false, status: 0, docs: [], error: err instanceof Error ? err.message : 'network_error' };
  }
}

/**
 * Atomic Create-If-Not-Exists in /telegramLogs/{eventId} using verified Firebase Bearer token.
 * Returns 'created' | 'duplicate' | 'error'.
 */
async function createTelegramLogIdempotent(
  eventId: string,
  type: string,
  bearerToken: string,
  orderId?: string,
  statusLabel = 'sent'
): Promise<'created' | 'duplicate' | 'error'> {
  if (!bearerToken || !/^[a-zA-Z0-9_\-]{1,128}$/.test(eventId)) return 'error';
  const fields: Record<string, unknown> = {
    eventId,
    type: type.slice(0, 220),
    status: String(statusLabel || 'sent').slice(0, 64),
  };
  if (orderId) {
    fields.orderId = orderId.slice(0, 128);
  }
  const result = await firestoreRestCreate(
    `telegramLogs/${eventId}`,
    fields,
    bearerToken,
    ['createdAt']
  );
  if (result.ok) return 'created';
  if (result.duplicate) return 'duplicate';
  return 'error';
}

// -----------------------------------------------------------------------------
// Server-Only Internal Firebase Email/Password Broker (Zero Browser Exposure)
// -----------------------------------------------------------------------------
interface InternalFirebaseSignInResult {
  ok: boolean;
  status: FirestoreAuthStatus;
  idToken?: string;
  refreshToken?: string;
  uid?: string;
  expiresAt?: number;
  firebaseErrorCode?: string | null;
  adminDocStatus?: number | null;
  adminDocExists?: boolean;
  adminDocActive?: boolean | null;
  adminDocRole?: string | null;
}

async function signInInternalFirebaseAdmin(): Promise<InternalFirebaseSignInResult> {
  const email = String(process.env.ADMIN_FIREBASE_EMAIL || '').trim();
  const password = String(process.env.ADMIN_FIREBASE_PASSWORD || '').trim();
  if (!email || !password) {
    return { ok: false, status: 'credentials_missing', firebaseErrorCode: 'MISSING_ENV_SECRETS' };
  }

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, returnSecureToken: true }),
        signal: AbortSignal.timeout(10_000),
      }
    );
    const data = (await res.json().catch(() => ({}))) as {
      idToken?: string;
      refreshToken?: string;
      localId?: string;
      expiresIn?: string;
      error?: { message?: string };
    };

    if (!res.ok || !data.idToken || !data.localId) {
      const msg = String(data.error?.message || `HTTP_${res.status}`);
      if (msg.includes('PASSWORD_LOGIN_DISABLED') || msg.includes('OPERATION_NOT_ALLOWED')) {
        return { ok: false, status: 'email_password_disabled', firebaseErrorCode: msg };
      }
      if (
        msg.includes('INVALID_LOGIN_CREDENTIALS') ||
        msg.includes('EMAIL_NOT_FOUND') ||
        msg.includes('INVALID_PASSWORD') ||
        msg.includes('INVALID_EMAIL') ||
        msg.includes('USER_DISABLED')
      ) {
        return { ok: false, status: 'invalid_credentials', firebaseErrorCode: msg };
      }
      return { ok: false, status: 'error', firebaseErrorCode: msg };
    }

    // Verify the internal service account UID is explicitly allowlisted, active, and has a rules-valid role in /admins/{uid}
    const adminDoc = await firestoreRestGet(`admins/${encodeURIComponent(data.localId)}`, data.idToken);
    const roleCheck = validateAdminDocForRules(adminDoc.status, adminDoc.data);
    if (!roleCheck.ok) {
      return {
        ok: false,
        status: 'not_in_admins_collection',
        uid: data.localId,
        firebaseErrorCode: roleCheck.firebaseErrorCode,
        adminDocStatus: adminDoc.status,
        adminDocExists: adminDoc.status === 200 && Boolean(adminDoc.data),
        adminDocActive: roleCheck.active,
        adminDocRole: roleCheck.role,
      };
    }

    const expiresInSec = Math.max(300, Number(data.expiresIn || 3600));
    return {
      ok: true,
      status: 'ready',
      idToken: data.idToken,
      refreshToken: data.refreshToken || '',
      uid: data.localId,
      expiresAt: Date.now() + expiresInSec * 1000,
      firebaseErrorCode: null,
      adminDocStatus: 200,
      adminDocExists: true,
      adminDocActive: true,
      adminDocRole: roleCheck.role || 'admin',
    };
  } catch (err) {
    return {
      ok: false,
      status: 'error',
      firebaseErrorCode: err instanceof Error ? err.message : 'NETWORK_ERROR',
    };
  }
}

// Shared server-level cached internal Firebase admin token (for Webhook, Deep Links & SLA Scheduler)
let serverInternalAuthCache: {
  idToken: string;
  refreshToken: string;
  uid: string;
  expiresAt: number;
} | null = null;

interface FirestoreCollectionProbe {
  ok: boolean;
  status: number;
  errorStatus?: string;
  errorMessage?: string;
}

interface ServerFirebaseStartupHealth {
  checked: boolean;
  checkedAt: string | null;
  envEmailSet: boolean;
  envPasswordSet: boolean;
  serviceAccountSignInOk: boolean;
  serviceAccountSignInReason: string;
  adminDocValid: boolean;
  adminDocExists: boolean | null;
  adminDocActive: boolean | null;
  adminDocRole: string | null;
  adminDocHttpStatus: number | null;
  adminDocReason: string;
  listProbe: {
    orders: FirestoreCollectionProbe | null;
    orderItems: FirestoreCollectionProbe | null;
    products: FirestoreCollectionProbe | null;
    categories: FirestoreCollectionProbe | null;
    admins: FirestoreCollectionProbe | null;
  };
}

function normalizeFirebaseAuthErrorCode(rawCode: string | null | undefined): string {
  const code = String(rawCode || '').trim();
  if (!code) return 'UNKNOWN_ERROR';
  if (code === 'MISSING_ENV_SECRETS') return 'MISSING_ENV_SECRETS';
  if (code.includes('PASSWORD_LOGIN_DISABLED') || code.includes('OPERATION_NOT_ALLOWED')) {
    return 'auth/operation-not-allowed';
  }
  if (code.includes('INVALID_LOGIN_CREDENTIALS')) return 'auth/invalid-credential';
  if (code.includes('INVALID_PASSWORD')) return 'auth/wrong-password';
  if (code.includes('EMAIL_NOT_FOUND')) return 'auth/user-not-found';
  if (code.includes('INVALID_EMAIL')) return 'auth/invalid-email';
  if (code.includes('USER_DISABLED')) return 'auth/user-disabled';
  if (code.includes('TOO_MANY_ATTEMPTS_TRY_LATER')) return 'auth/too-many-requests';
  // Never echo emails, tokens, or multi-word secrets in health output
  const safe = code.replace(/[^\s@]*@[^\s@]*/g, '[redacted]').slice(0, 80);
  return safe || 'UNKNOWN_ERROR';
}

const serverFirebaseHealth: ServerFirebaseStartupHealth = {
  checked: false,
  checkedAt: null,
  envEmailSet: false,
  envPasswordSet: false,
  serviceAccountSignInOk: false,
  serviceAccountSignInReason: 'not_checked',
  adminDocValid: false,
  adminDocExists: null,
  adminDocActive: null,
  adminDocRole: null,
  adminDocHttpStatus: null,
  adminDocReason: 'not_checked',
  listProbe: {
    orders: null,
    orderItems: null,
    products: null,
    categories: null,
    admins: null,
  },
};

async function probeFirestoreListStatus(col: string, bearerToken: string): Promise<FirestoreCollectionProbe> {
  const res = await firestoreRestListDocs(col, bearerToken, 1, 1);
  return {
    ok: res.ok,
    status: res.status,
    ...(res.errorStatus ? { errorStatus: res.errorStatus } : {}),
    ...(res.error ? { errorMessage: res.error.replace(/[^\s@]*@[^\s@]*/g, '[redacted]').slice(0, 200) } : {}),
  };
}

let serverFirebaseHealthPromise: Promise<ServerFirebaseStartupHealth> | null = null;

async function runServerFirebaseHealthCheck(): Promise<ServerFirebaseStartupHealth> {
  if (serverFirebaseHealthPromise) {
    return serverFirebaseHealthPromise;
  }
  serverFirebaseHealthPromise = (async () => {
    const envEmailSet = Boolean(String(process.env.ADMIN_FIREBASE_EMAIL || '').trim());
    const envPasswordSet = Boolean(String(process.env.ADMIN_FIREBASE_PASSWORD || '').trim());
    const signedIn = await signInInternalFirebaseAdmin();
    const signInSucceeded = signedIn.ok || signedIn.status === 'not_in_admins_collection';

    if (signedIn.ok && signedIn.idToken && signedIn.uid && signedIn.expiresAt) {
      serverInternalAuthCache = {
        idToken: signedIn.idToken,
        refreshToken: signedIn.refreshToken || '',
        uid: signedIn.uid,
        expiresAt: signedIn.expiresAt,
      };
    }

    serverFirebaseHealth.checked = true;
    serverFirebaseHealth.checkedAt = new Date().toISOString();
    serverFirebaseHealth.envEmailSet = envEmailSet;
    serverFirebaseHealth.envPasswordSet = envPasswordSet;
    serverFirebaseHealth.serviceAccountSignInOk = signInSucceeded;
    serverFirebaseHealth.serviceAccountSignInReason = signInSucceeded
      ? 'ok'
      : normalizeFirebaseAuthErrorCode(signedIn.firebaseErrorCode);

    if (signInSucceeded) {
      serverFirebaseHealth.adminDocValid = Boolean(signedIn.ok);
      serverFirebaseHealth.adminDocExists = signedIn.adminDocExists ?? null;
      serverFirebaseHealth.adminDocActive = signedIn.adminDocActive ?? null;
      serverFirebaseHealth.adminDocRole = signedIn.adminDocRole ?? null;
      serverFirebaseHealth.adminDocHttpStatus = signedIn.adminDocStatus ?? null;
      serverFirebaseHealth.adminDocReason = signedIn.ok
        ? 'ok'
        : String(signedIn.firebaseErrorCode || 'ADMIN_DOC_INVALID');
      if (signedIn.ok && signedIn.idToken) {
        const [orders, orderItems, products, categories, admins] = await Promise.all([
          probeFirestoreListStatus('orders', signedIn.idToken),
          probeFirestoreListStatus('orderItems', signedIn.idToken),
          probeFirestoreListStatus('products', signedIn.idToken),
          probeFirestoreListStatus('categories', signedIn.idToken),
          probeFirestoreListStatus('admins', signedIn.idToken),
        ]);
        serverFirebaseHealth.listProbe = { orders, orderItems, products, categories, admins };
      } else {
        serverFirebaseHealth.listProbe = { orders: null, orderItems: null, products: null, categories: null, admins: null };
      }
    } else {
      serverFirebaseHealth.adminDocValid = false;
      serverFirebaseHealth.adminDocExists = null;
      serverFirebaseHealth.adminDocActive = null;
      serverFirebaseHealth.adminDocRole = null;
      serverFirebaseHealth.adminDocHttpStatus = null;
      serverFirebaseHealth.adminDocReason = 'not_checked_signin_failed';
      serverFirebaseHealth.listProbe = { orders: null, orderItems: null, products: null, categories: null, admins: null };
    }

    return { ...serverFirebaseHealth };
  })().finally(() => {
    serverFirebaseHealthPromise = null;
  });
  return serverFirebaseHealthPromise;
}

async function refreshFirebaseToken(refreshToken: string): Promise<{
  idToken: string;
  refreshToken: string;
  expiresAt: number;
} | null> {
  if (!refreshToken) return null;
  try {
    const body = new URLSearchParams();
    body.set('grant_type', 'refresh_token');
    body.set('refresh_token', refreshToken);

    const res = await fetch(
      `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(10_000),
      }
    );
    const data = (await res.json().catch(() => ({}))) as {
      id_token?: string;
      refresh_token?: string;
      expires_in?: string;
    };
    if (res.ok && data.id_token) {
      const expiresInSec = Math.max(300, Number(data.expires_in || 3600));
      return {
        idToken: data.id_token,
        refreshToken: data.refresh_token || refreshToken,
        expiresAt: Date.now() + expiresInSec * 1000,
      };
    }
  } catch {
    // ignore and let caller re-sign-in
  }
  return null;
}

async function getServerInternalAdminToken(): Promise<string> {
  if (
    serverInternalAuthCache &&
    serverInternalAuthCache.idToken &&
    serverInternalAuthCache.expiresAt > Date.now() + 3 * 60 * 1000
  ) {
    return serverInternalAuthCache.idToken;
  }
  if (serverInternalAuthCache?.refreshToken) {
    const refreshed = await refreshFirebaseToken(serverInternalAuthCache.refreshToken);
    if (refreshed) {
      serverInternalAuthCache = {
        ...serverInternalAuthCache,
        ...refreshed,
      };
      return refreshed.idToken;
    }
  }
  const signedIn = await signInInternalFirebaseAdmin();
  if (signedIn.ok && signedIn.idToken && signedIn.uid && signedIn.expiresAt) {
    serverInternalAuthCache = {
      idToken: signedIn.idToken,
      refreshToken: signedIn.refreshToken || '',
      uid: signedIn.uid,
      expiresAt: signedIn.expiresAt,
    };
    return signedIn.idToken;
  }
  return '';
}

async function getValidAdminFirebaseToken(session: AdminSessionRecord): Promise<string> {
  if (session.firestoreAuthStatus !== 'ready' || !session.firebaseIdToken) {
    return '';
  }
  if (session.firebaseTokenExp > Date.now() + 3 * 60 * 1000) {
    return session.firebaseIdToken;
  }
  const refreshed = await refreshFirebaseToken(session.firebaseRefreshToken);
  if (refreshed) {
    session.firebaseIdToken = refreshed.idToken;
    session.firebaseRefreshToken = refreshed.refreshToken;
    session.firebaseTokenExp = refreshed.expiresAt;
    return refreshed.idToken;
  }

  const reauth = await signInInternalFirebaseAdmin();
  if (reauth.ok && reauth.idToken && reauth.expiresAt) {
    session.firebaseIdToken = reauth.idToken;
    session.firebaseRefreshToken = reauth.refreshToken || '';
    session.firebaseTokenExp = reauth.expiresAt;
    return reauth.idToken;
  }
  return '';
}

async function verifyAdminTokenAgainstRules(
  token: string,
  expectedUid?: string | null
): Promise<{ ok: boolean; uid: string | null; reason: string | null }> {
  const claims = inspectCommitTokenClaims(token, PROJECT_ID);
  if (claims.malformed || claims.provider !== 'password' || claims.audMatch === false || claims.issMatch === false || !claims.uidPresent) {
    return { ok: false, uid: null, reason: 'invalid_token_claims' };
  }
  if (claims.expired === true || (claims.remainingSec !== null && claims.remainingSec < 120)) {
    return { ok: false, uid: null, reason: 'token_expiring_or_expired' };
  }
  let uid: string | null = null;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as {
      sub?: string;
      user_id?: string;
    };
    uid = String(payload.sub || payload.user_id || '').trim() || null;
  } catch {
    return { ok: false, uid: null, reason: 'token_decode_failed' };
  }
  if (!uid) return { ok: false, uid: null, reason: 'uid_missing' };
  if (expectedUid && uid !== expectedUid) {
    return { ok: false, uid, reason: 'admin_uid_mismatch' };
  }
  const adminDoc = await firestoreRestGet(`admins/${encodeURIComponent(uid)}`, token);
  const roleCheck = validateAdminDocForRules(adminDoc.status, adminDoc.data);
  if (!roleCheck.ok) {
    return { ok: false, uid, reason: roleCheck.firebaseErrorCode || `admin_doc_http_${adminDoc.status}` };
  }
  return { ok: true, uid, reason: null };
}

/**
 * Guarantees a fresh, verified Firebase ID Token bound to the exact authenticated admin UID
 * (matching aud, iss, provider=password, non-expired exp, and active /admins/{uid} role)
 * before executing Firestore REST POST :commit operations.
 */
async function ensureFreshVerifiedAdminToken(
  session?: AdminSessionRecord
): Promise<{ ok: true; token: string; uid: string } | { ok: false; error: string }> {
  const expectedUid = session?.firebaseUid || null;
  let candidate = session ? await getValidAdminFirebaseToken(session) : await getServerInternalAdminToken();
  if (!candidate && !expectedUid) {
    candidate = await getServerInternalAdminToken();
  }
  if (candidate) {
    const check = await verifyAdminTokenAgainstRules(candidate, expectedUid);
    if (check.ok && check.uid) {
      return { ok: true, token: candidate, uid: check.uid };
    }
    if (check.reason === 'admin_uid_mismatch') {
      return { ok: false, error: 'admin_uid_mismatch' };
    }
  }

  // Force refresh once via refreshToken if available, otherwise re-sign in cleanly
  if (session?.firebaseRefreshToken) {
    const refreshed = await refreshFirebaseToken(session.firebaseRefreshToken);
    if (refreshed) {
      session.firebaseIdToken = refreshed.idToken;
      session.firebaseRefreshToken = refreshed.refreshToken;
      session.firebaseTokenExp = refreshed.expiresAt;
      const check2 = await verifyAdminTokenAgainstRules(refreshed.idToken, expectedUid);
      if (check2.ok && check2.uid) {
        return { ok: true, token: refreshed.idToken, uid: check2.uid };
      }
    }
  }

  const reauth = await signInInternalFirebaseAdmin();
  if (reauth.ok && reauth.idToken && reauth.uid && reauth.expiresAt) {
    if (expectedUid && reauth.uid !== expectedUid) {
      return { ok: false, error: 'admin_uid_mismatch' };
    }
    if (session) {
      session.firebaseIdToken = reauth.idToken;
      session.firebaseRefreshToken = reauth.refreshToken || '';
      session.firebaseTokenExp = reauth.expiresAt;
      session.firebaseUid = reauth.uid;
      session.firestoreAuthStatus = 'ready';
    }
    serverInternalAuthCache = {
      idToken: reauth.idToken,
      refreshToken: reauth.refreshToken || '',
      uid: reauth.uid,
      expiresAt: reauth.expiresAt,
    };
    return { ok: true, token: reauth.idToken, uid: reauth.uid };
  }
  return { ok: false, error: reauth.firebaseErrorCode || 'firestore_admin_not_ready' };
}

// -----------------------------------------------------------------------------
// Express Request Auth Middlewares
// -----------------------------------------------------------------------------
interface AuthedRequest extends express.Request {
  authUser?: VerifiedFirebaseUser;
  adminSession?: AdminSessionRecord;
}

function extractBearer(req: express.Request): string {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return '';
  return authHeader.slice(7).trim();
}

function requireAdminSession(
  req: AuthedRequest,
  res: express.Response,
  next: express.NextFunction
): void {
  const session = getValidAdminSessionFromReq(req);
  if (!session) {
    res.status(401).json({
      ok: false,
      authCategory: 'API_AUTH',
      error: 'admin_unauthorized',
      message: 'برای انجام این عملیات، ابتدا با حساب Firebase Auth مدیر وارد شوید.',
    });
    return;
  }
  req.adminSession = session;
  next();
}

async function requireCustomerOrAdmin(
  req: AuthedRequest,
  res: express.Response,
  next: express.NextFunction
): Promise<void> {
  // 1) Try Firebase Anonymous / Password customer Bearer token
  const bearer = extractBearer(req);
  if (bearer) {
    try {
      req.authUser = await verifyFirebaseIdToken(bearer);
      next();
      return;
    } catch {
      // fall through to check admin cookie session
    }
  }

  // 2) Allow server-issued short-lived guest order token strictly bound to req.body.orderId
  const guestOrderToken = String(req.headers[GUEST_ORDER_TOKEN_HEADER] || '').trim();
  const reqOrderId = String(req.body?.orderId || '').trim();
  if (guestOrderToken && reqOrderId && isSameOriginRequest(req) && verifyGuestOrderToken(guestOrderToken, reqOrderId)) {
    const serverToken = await getServerInternalAdminToken();
    if (serverToken) {
      req.authUser = {
        uid: deriveGuestOrderUid(reqOrderId),
        isAnonymous: true,
        provider: 'guest_order_token',
        token: serverToken,
      };
      next();
      return;
    }
  }

  // 3) Allow active password-only admin session (e.g., admin running E2E verification)
  const adminSession = getValidAdminSessionFromReq(req);
  if (adminSession && isSameOriginRequest(req)) {
    const adminToken = await getValidAdminFirebaseToken(adminSession);
    if (adminToken && adminSession.firebaseUid) {
      req.adminSession = adminSession;
      req.authUser = {
        uid: adminSession.firebaseUid,
        isAnonymous: false,
        provider: 'password',
        token: adminToken,
      };
      next();
      return;
    }
  }

  res.status(401).json({
    ok: false,
    error: 'unauthorized',
    message: 'نشست احراز هویت معتبر یافت نشد.',
  });
}

// -----------------------------------------------------------------------------
// Normalization Helpers
// -----------------------------------------------------------------------------
function toAsciiDigits(input: string): string {
  const map: Record<string, string> = {
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
    '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
    '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  };
  return String(input || '').replace(/[۰-۹٠-٩]/g, (ch) => map[ch] || ch);
}

function phoneLast10(phone: string): string {
  const digits = toAsciiDigits(phone).replace(/\D/g, '');
  if (digits.length < 10) return '';
  return digits.slice(-10);
}

function computeTrackKey(orderCode: string, phone: string): string {
  const cleanCode = toAsciiDigits(orderCode).trim().toUpperCase();
  const p10 = phoneLast10(phone);
  if (!cleanCode || !p10) return '';
  return crypto.createHash('sha256').update(`${cleanCode}|${p10}`).digest('hex');
}

// -----------------------------------------------------------------------------
// Cloudinary & Telegram Config (Strictly server-side process.env)
// -----------------------------------------------------------------------------
function stripEnvWrappingQuotes(raw: unknown): string {
  const trimmed = String(raw || '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

const CLOUDINARY_CLOUD_NAME_RE = /^[a-z0-9_-]{2,64}$/;

function getCloudinaryConfig() {
  let cloudName = stripEnvWrappingQuotes(process.env.CLOUDINARY_CLOUD_NAME);
  let apiKey = stripEnvWrappingQuotes(process.env.CLOUDINARY_API_KEY);
  let apiSecret = stripEnvWrappingQuotes(process.env.CLOUDINARY_API_SECRET);

  const rawUrl = stripEnvWrappingQuotes(process.env.CLOUDINARY_URL);
  if ((!cloudName || !apiKey || !apiSecret) && rawUrl.startsWith('cloudinary://')) {
    try {
      const parsed = new URL(rawUrl);
      if (!cloudName && parsed.hostname) cloudName = decodeURIComponent(parsed.hostname).trim();
      if (!apiKey && parsed.username) apiKey = decodeURIComponent(parsed.username).trim();
      if (!apiSecret && parsed.password) apiSecret = decodeURIComponent(parsed.password).trim();
    } catch {
      // ignore malformed CLOUDINARY_URL
    }
  }

  const configured = Boolean(cloudName && apiKey && apiSecret);
  const cloudNameFormatValid = Boolean(cloudName && CLOUDINARY_CLOUD_NAME_RE.test(cloudName));
  const ready = configured && cloudNameFormatValid;

  let issueCode: string | null = null;
  let issueMessageFa: string | null = null;
  if (!configured) {
    issueCode = 'missing_credentials';
    issueMessageFa =
      'تنظیمات Cloudinary روی سرور کامل نیست. مقادیر CLOUDINARY_CLOUD_NAME، CLOUDINARY_API_KEY و CLOUDINARY_API_SECRET را در Secrets سرور ثبت کنید.';
  } else if (!cloudNameFormatValid) {
    issueCode = 'invalid_cloud_name_format';
    issueMessageFa =
      'مقدار CLOUDINARY_CLOUD_NAME در Secrets سرور معتبر نیست: نام محیط ابری Cloudinary همیشه باید فقط با حروف کوچک انگلیسی، عدد، خط تیره یا زیرخط باشد (دقیقاً فیلد Cloud Name در بخش Product Environment Credentials داشبورد Cloudinary — نه نام نمایشی یا نام شخصی).';
  }

  return {
    configured,
    ready,
    cloudNameFormatValid,
    issueCode,
    issueMessageFa,
    cloudName,
    apiKey,
    apiSecret,
  };
}

function mapCloudinaryErrorFa(rawReason: string): string {
  const reason = String(rawReason || '').trim();
  if (/invalid\s+cloud_name/i.test(reason)) {
    return 'بارگذاری تصویر ناموفق بود: مقدار CLOUDINARY_CLOUD_NAME در Secrets سرور اشتباه است. لطفاً دقیقاً «Cloud Name» (با حروف کوچک انگلیسی) را از داشبورد Cloudinary کپی و جایگزین کنید (نه نام شخصی یا حروف بزرگ).';
  }
  if (/invalid\s+signature/i.test(reason)) {
    return 'بارگذاری تصویر ناموفق بود: امضای Cloudinary نامعتبر است. لطفاً مقدار CLOUDINARY_API_SECRET را در Secrets بررسی کنید.';
  }
  if (/unknown\s+api[_\s]?key/i.test(reason)) {
    return 'بارگذاری تصویر ناموفق بود: مقدار CLOUDINARY_API_KEY در Secrets سرور معتبر نیست.';
  }
  return reason ? `بارگذاری تصویر در Cloudinary ناموفق بود: ${reason}` : 'بارگذاری تصویر در Cloudinary ناموفق بود.';
}

function getTelegramConfig() {
  const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = String(process.env.TELEGRAM_CHAT_ID || '').trim();
  return {
    configured: Boolean(token && chatId),
    hasToken: Boolean(token),
    hasChatId: Boolean(chatId),
    token,
    chatId,
  };
}

function getTelegramWebhookSecret(): string {
  const explicit = String(process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  if (explicit) return explicit;
  const tg = getTelegramConfig();
  if (!tg.token) return '';
  return crypto
    .createHash('sha256')
    .update(`nova-sport-tg-webhook:${tg.token}`)
    .digest('hex')
    .slice(0, 48);
}

let cachedBotUsername = '';
async function getCachedBotUsername(): Promise<string> {
  if (cachedBotUsername) return cachedBotUsername;
  const tg = getTelegramConfig();
  if (!tg.token) return '';
  const me = await tgGetMe(tg.token);
  if (me.ok && me.username) {
    cachedBotUsername = me.username;
    return cachedBotUsername;
  }
  return '';
}

function signCloudinaryParams(
  params: Record<string, string | number>,
  apiSecret: string
): string {
  const toSign = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return crypto.createHash('sha1').update(`${toSign}${apiSecret}`).digest('hex');
}

function detectImageMagic(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return 'image/png';
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) return 'image/webp';
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1' || brand === 'miaf') return 'image/avif';
  }
  return null;
}

function isValidCloudinaryPublicId(publicId: string): boolean {
  const clean = String(publicId || '').trim();
  return Boolean(clean && !clean.includes('..') && VALID_CLOUDINARY_PUBLIC_ID_RE.test(clean));
}

async function uploadBufferToCloudinary(params: {
  cfg: ReturnType<typeof getCloudinaryConfig>;
  buffer: Buffer;
  detectedMime: string;
  scope: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | {
      ok: true;
      provider: 'cloudinary';
      url: string;
      publicId: string;
      width: number | null;
      height: number | null;
      format: string | null;
      bytes: number;
    }
  | { ok: false; error: string; status: number; message: string }
> {
  const { cfg, buffer, detectedMime, scope } = params;
  if (!cfg.ready) {
    return {
      ok: false,
      error: cfg.issueCode || 'cloudinary_not_configured',
      status: 503,
      message: cfg.issueMessageFa || 'تنظیمات Cloudinary روی سرور کامل نیست.',
    };
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const folder = `nova-sport/${scope}`;
  const publicIdBase = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
  const signature = signCloudinaryParams({ folder, public_id: publicIdBase, timestamp }, cfg.apiSecret);

  const form = new FormData();
  form.append(
    'file',
    new Blob([new Uint8Array(buffer)], { type: detectedMime }),
    `${publicIdBase}.${detectedMime === 'image/jpeg' ? 'jpg' : detectedMime.split('/')[1] || 'img'}`
  );
  form.append('api_key', cfg.apiKey);
  form.append('timestamp', String(timestamp));
  form.append('folder', folder);
  form.append('public_id', publicIdBase);
  form.append('signature', signature);

  const doFetch = params.fetchImpl ?? fetch;
  try {
    const cloudRes = await doFetch(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/image/upload`,
      {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(30_000),
      }
    );
    const cloudData = (await cloudRes.json().catch(() => ({}))) as {
      secure_url?: string;
      url?: string;
      public_id?: string;
      width?: number;
      height?: number;
      format?: string;
      bytes?: number;
      error?: { message?: string };
    };
    if (!cloudRes.ok || !cloudData.secure_url) {
      const rawMsg = cloudData.error?.message || `http_${cloudRes.status}`;
      return {
        ok: false,
        error: 'cloudinary_upload_failed',
        status: cloudRes.status >= 400 && cloudRes.status < 600 ? cloudRes.status : 502,
        message: mapCloudinaryErrorFa(rawMsg),
      };
    }
    return {
      ok: true,
      provider: 'cloudinary',
      url: cloudData.secure_url,
      publicId: cloudData.public_id || `${folder}/${publicIdBase}`,
      width: typeof cloudData.width === 'number' ? cloudData.width : null,
      height: typeof cloudData.height === 'number' ? cloudData.height : null,
      format: cloudData.format || null,
      bytes: typeof cloudData.bytes === 'number' ? cloudData.bytes : buffer.length,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'network_error';
    return {
      ok: false,
      error: 'cloudinary_network_error',
      status: 502,
      message: mapCloudinaryErrorFa(reason),
    };
  }
}

async function destroyCloudinaryPublicId(
  publicId: string
): Promise<{ ok: boolean; result?: string; error?: string }> {
  const cfg = getCloudinaryConfig();
  if (!cfg.configured) {
    return { ok: false, error: 'cloudinary_not_configured' };
  }
  if (!isValidCloudinaryPublicId(publicId)) {
    return { ok: false, error: 'invalid_public_id' };
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signCloudinaryParams({ public_id: publicId, timestamp }, cfg.apiSecret);

  try {
    const form = new URLSearchParams();
    form.append('public_id', publicId);
    form.append('timestamp', String(timestamp));
    form.append('api_key', cfg.apiKey);
    form.append('signature', signature);

    const cloudRes = await fetch(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/image/destroy`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(15_000),
      }
    );
    const cloudData = (await cloudRes.json().catch(() => ({}))) as {
      result?: string;
      error?: { message?: string };
    };

    if (!cloudRes.ok || (cloudData.result !== 'ok' && cloudData.result !== 'not found')) {
      const msg = cloudData.error?.message || `http_${cloudRes.status}`;
      console.warn(`[media] Cloudinary destroy failed (${cloudRes.status}) for ${publicId}: ${msg}`);
      return { ok: false, error: msg };
    }
    return { ok: true, result: cloudData.result };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'network_error';
    console.warn(`[media] Cloudinary destroy network error for ${publicId}: ${msg}`);
    return { ok: false, error: msg };
  }
}

/**
 * Uploads a customer payment receipt privately to Cloudinary (type='authenticated').
 * NEVER returns or stores a permanent public URL — receipts are ONLY served through
 * the admin-authenticated server proxy endpoint /api/admin/receipts/:orderId/image.
 */
async function uploadPrivateReceiptToCloudinary(
  buffer: Buffer,
  mimeType: string,
  orderId: string
): Promise<{ ok: boolean; publicId?: string; format?: string; bytes?: number; error?: string }> {
  const cfg = getCloudinaryConfig();
  if (!cfg.configured) {
    return { ok: false, error: 'cloudinary_not_configured' };
  }
  const folder = 'nova-sport/receipts';
  const safeOrder = orderId.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 40);
  const entropy = crypto.randomBytes(8).toString('hex');
  const publicIdBase = `receipt_${safeOrder}_${Date.now()}_${entropy}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signCloudinaryParams(
    {
      folder,
      public_id: publicIdBase,
      timestamp,
      type: 'authenticated',
    },
    cfg.apiSecret
  );

  try {
    const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buffer)], { type: mimeType }), `receipt.${ext}`);
    form.append('folder', folder);
    form.append('public_id', publicIdBase);
    form.append('type', 'authenticated');
    form.append('timestamp', String(timestamp));
    form.append('api_key', cfg.apiKey);
    form.append('signature', signature);

    const cloudRes = await fetch(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/image/upload`,
      { method: 'POST', body: form, signal: AbortSignal.timeout(20_000) }
    );
    const cloudData = (await cloudRes.json().catch(() => ({}))) as {
      public_id?: string;
      format?: string;
      bytes?: number;
      error?: { message?: string };
    };
    if (!cloudRes.ok || !cloudData.public_id) {
      return { ok: false, error: cloudData.error?.message || `cloudinary_http_${cloudRes.status}` };
    }
    return {
      ok: true,
      publicId: cloudData.public_id,
      format: cloudData.format || ext,
      bytes: cloudData.bytes ?? buffer.length,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'cloudinary_network_error' };
  }
}

/**
 * Fetches private receipt bytes strictly server-side using a short-lived signed Cloudinary
 * private download URL (or falls back to Telegram getFile if Cloudinary wasn't used).
 */
async function fetchPrivateReceiptBytes(params: {
  publicId?: string;
  format?: string;
  telegramFileId?: string;
}): Promise<{ ok: boolean; buffer?: Buffer; mimeType?: string; error?: string }> {
  const cfg = getCloudinaryConfig();
  if (params.publicId && cfg.configured) {
    const timestamp = Math.floor(Date.now() / 1000);
    const expiresAt = timestamp + 120; // 2-minute ephemeral server-only download
    const format = String(params.format || 'jpg').replace(/[^a-zA-Z0-9]/g, '') || 'jpg';
    const signParams: Record<string, string | number> = {
      expires_at: expiresAt,
      format,
      public_id: params.publicId,
      timestamp,
      type: 'authenticated',
    };
    const signature = signCloudinaryParams(signParams, cfg.apiSecret);
    const qs = new URLSearchParams({
      api_key: cfg.apiKey,
      expires_at: String(expiresAt),
      format,
      public_id: params.publicId,
      signature,
      timestamp: String(timestamp),
      type: 'authenticated',
    });
    try {
      const res = await fetch(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/image/download?${qs.toString()}`,
        { signal: AbortSignal.timeout(15_000) }
      );
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        const detected = detectImageMagic(buf) || 'image/jpeg';
        return { ok: true, buffer: buf, mimeType: detected };
      }
    } catch {
      // fall through to Telegram file fallback if present
    }
  }

  const tg = getTelegramConfig();
  if (params.telegramFileId && tg.token) {
    const dl = await tgDownloadFile(tg.token, params.telegramFileId, MAX_FILE_SIZE_BYTES);
    if (dl.ok && dl.buffer) {
      const detected = detectImageMagic(dl.buffer) || 'image/jpeg';
      return { ok: true, buffer: dl.buffer, mimeType: detected };
    }
    return { ok: false, error: dl.error || 'receipt_download_failed' };
  }

  return { ok: false, error: 'receipt_not_available' };
}

function appendOrderHistory(
  existing: unknown,
  entry: {
    type: string;
    from?: string;
    to: string;
    by?: string;
    note?: string;
  }
): Array<{ at: string; by: string; type: string; from: string; to: string; note: string }> {
  // Strictly emits ONLY keys permitted by firestore.rules isBoundedStatusHistory():
  // ['at', 'by', 'type', 'from', 'to', 'note'] (max 25 entries).
  const list = Array.isArray(existing)
    ? existing
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          at: String(item.at || new Date().toISOString()).slice(0, 64),
          by: String(item.by || 'سیستم').slice(0, 80),
          type: String(item.type || 'status').slice(0, 48),
          from: String(item.from ?? '').slice(0, 64),
          to: String(item.to ?? item.status ?? '').slice(0, 64),
          note: String(item.note || '').slice(0, 200),
        }))
    : [];
  list.push({
    at: new Date().toISOString(),
    by: String(entry.by || 'سیستم').slice(0, 80),
    type: String(entry.type || 'status').slice(0, 48),
    from: String(entry.from ?? '').slice(0, 64),
    to: String(entry.to || '').slice(0, 64),
    note: String(entry.note || '').slice(0, 200),
  });
  return list.slice(-25);
}

function normalizeBankCardNumber(raw: string): string {
  return toAsciiDigits(String(raw || '')).replace(/\D/g, '');
}

async function getBankPaymentSettings(bearerToken: string): Promise<{
  complete: boolean;
  cardNumber: string;
  cardHolder: string;
  bankName: string;
  updatedAt: string | null;
}> {
  const { status, data } = await firestoreRestGet('storeSettings/payment', bearerToken);
  if (status !== 200 || !data) {
    return { complete: false, cardNumber: '', cardHolder: '', bankName: '', updatedAt: null };
  }
  const cardNumber = normalizeBankCardNumber(String(data.cardNumber || ''));
  const cardHolder = String(data.cardHolder || '').trim();
  const bankName = String(data.bankName || '').trim();
  return {
    complete: cardNumber.length === 16 && cardHolder.length >= 2 && bankName.length >= 2,
    cardNumber,
    cardHolder,
    bankName,
    updatedAt: data.updatedAt ? String(data.updatedAt) : null,
  };
}

async function getPublicStorePhone(): Promise<string> {
  try {
    const { status, data } = await firestoreRestGet('storeSettings/main');
    if (status === 200 && data?.phone) {
      return String(data.phone).trim();
    }
  } catch {
    // ignore
  }
  return '09155834117';
}

// -----------------------------------------------------------------------------
// Server-Side 20h Warning & 24h Overdue SLA Monitor (Strictly Server-Driven)
// -----------------------------------------------------------------------------
const SLA_WARNING_MS = 20 * 60 * 60 * 1000;
const SLA_OVERDUE_MS = 24 * 60 * 60 * 1000;
const SLA_SKIP_STATUSES = new Set([
  'awaiting_admin_confirmation',
  'rejected',
  'expired',
  'handed_to_carrier',
  'shipped',
  'in_transit',
  'shipping',
  'delivered',
  'canceled',
  'cancelled',
]);
let slaSweepInProgress = false;

async function runSlaMonitorSweep(): Promise<{
  ok: boolean;
  checked: number;
  warnings20hSent: number;
  overdue24hSent: number;
  skippedReason?: string;
}> {
  if (slaSweepInProgress) {
    return { ok: true, checked: 0, warnings20hSent: 0, overdue24hSent: 0, skippedReason: 'already_running' };
  }
  const tg = getTelegramConfig();
  if (!tg.configured) {
    return { ok: false, checked: 0, warnings20hSent: 0, overdue24hSent: 0, skippedReason: 'telegram_not_configured' };
  }
  const adminToken = await getServerInternalAdminToken();
  if (!adminToken) {
    return { ok: false, checked: 0, warnings20hSent: 0, overdue24hSent: 0, skippedReason: 'firestore_admin_not_ready' };
  }

  slaSweepInProgress = true;
  let checked = 0;
  let warnings20hSent = 0;
  let overdue24hSent = 0;

  try {
    const q = await firestoreRestQuery(
      'orders',
      [{ field: 'paymentStatus', op: 'EQUAL', value: 'paid' }],
      adminToken,
      200
    );
    if (!q.ok) {
      return { ok: false, checked: 0, warnings20hSent: 0, overdue24hSent: 0, skippedReason: q.error || 'query_failed' };
    }

    const nowMs = Date.now();
    for (const order of q.docs) {
      const orderId = String(order.id || '');
      const status = String(order.status || 'new');
      if (!orderId || SLA_SKIP_STATUSES.has(status)) continue;
      if (order.handedToCarrierAt || order.trackingCode) continue;

      const paidAtRaw = order.paidAt ? String(order.paidAt) : '';
      const paidAtMs = paidAtRaw ? Date.parse(paidAtRaw) : NaN;
      if (!Number.isFinite(paidAtMs)) continue;

      checked += 1;
      const elapsedMs = nowMs - paidAtMs;
      const elapsedHours = elapsedMs / (60 * 60 * 1000);

      // 24h overdue urgent admin alert (NEVER sends a shipped message to customer!)
      if (elapsedMs >= SLA_OVERDUE_MS && !order.slaOverdue24hSentAt) {
        const eventId = `sla-24h-${orderId}`;
        const existingLog = await firestoreRestGet(`telegramLogs/${encodeURIComponent(eventId)}`, adminToken);
        if (existingLog.status === 200) {
          // Self-heal order marker if process restarted between telegramLogs write and order patch
          await firestoreRestPatch(
            `orders/${encodeURIComponent(orderId)}`,
            {},
            adminToken,
            ['slaOverdue24hSentAt', 'updatedAt']
          );
        } else {
          const msg = buildAdminSlaAlertMessage({
            level: 'overdue_24h',
            orderCode: String(order.orderCode || orderId),
            customerName: String(order.customerName || ''),
            phone: String(order.phone || ''),
            total: Number(order.total || 0),
            paidAt: paidAtRaw,
            elapsedHours,
          });
          const sent = await tgSendText(tg.token, tg.chatId, msg);
          if (sent.ok) {
            await createTelegramLogIdempotent(
              eventId,
              'sla_overdue_24h',
              adminToken,
              orderId,
              sent.messageId ? `sent:${sent.messageId}` : 'sent'
            );
            await firestoreRestPatch(
              `orders/${encodeURIComponent(orderId)}`,
              {},
              adminToken,
              ['slaOverdue24hSentAt', 'updatedAt']
            );
            overdue24hSent += 1;
          }
        }
      } else if (elapsedMs >= SLA_WARNING_MS && !order.slaWarning20hSentAt) {
        const eventId = `sla-20h-${orderId}`;
        const existingLog = await firestoreRestGet(`telegramLogs/${encodeURIComponent(eventId)}`, adminToken);
        if (existingLog.status === 200) {
          await firestoreRestPatch(
            `orders/${encodeURIComponent(orderId)}`,
            {},
            adminToken,
            ['slaWarning20hSentAt', 'updatedAt']
          );
        } else {
          const msg = buildAdminSlaAlertMessage({
            level: 'warning_20h',
            orderCode: String(order.orderCode || orderId),
            customerName: String(order.customerName || ''),
            phone: String(order.phone || ''),
            total: Number(order.total || 0),
            paidAt: paidAtRaw,
            elapsedHours,
          });
          const sent = await tgSendText(tg.token, tg.chatId, msg);
          if (sent.ok) {
            await createTelegramLogIdempotent(
              eventId,
              'sla_warning_20h',
              adminToken,
              orderId,
              sent.messageId ? `sent:${sent.messageId}` : 'sent'
            );
            await firestoreRestPatch(
              `orders/${encodeURIComponent(orderId)}`,
              {},
              adminToken,
              ['slaWarning20hSentAt', 'updatedAt']
            );
            warnings20hSent += 1;
          }
        }
      }
    }

    return { ok: true, checked, warnings20hSent, overdue24hSent };
  } finally {
    slaSweepInProgress = false;
  }
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1,
  },
});

const FIRESTORE_PROXY_AGENT = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 15_000,
  maxSockets: 64,
  timeout: 30_000,
});

const EXPECTED_DB_RESOURCE = `projects/${PROJECT_ID}/databases/${DATABASE_ID}`;
const EXPECTED_V1_PREFIX =
  `/v1/projects/${encodeURIComponent(PROJECT_ID)}` +
  `/databases/${encodeURIComponent(DATABASE_ID)}/`;

const FIRESTORE_PROXY_ALLOWED_REQ_HEADERS = new Set([
  'authorization',
  'content-type',
  'content-length',
  'accept',
  'accept-language',
  'x-goog-api-client',
  'x-goog-api-key',
  'x-goog-request-params',
  'x-goog-encode-response-if-executable',
  'x-webchannel-content-type',
  'x-firebase-gmpid',
  'x-firebase-appcheck',
  'x-http-session-id',
  'x-client-version',
  'user-agent',
]);

const FIRESTORE_PROXY_SKIP_RES_HEADERS = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-connection',
  'alt-svc',
  'set-cookie',
  'content-security-policy',
  'strict-transport-security',
]);

async function proxyToCloudFirestore(req: express.Request, res: express.Response): Promise<void> {
  const upstreamHeaders: Record<string, string | string[]> = {
    host: 'firestore.googleapis.com',
  };

  for (const [key, val] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    if (val !== undefined && FIRESTORE_PROXY_ALLOWED_REQ_HEADERS.has(lower)) {
      upstreamHeaders[lower] = val;
    }
  }

  // For verified same-origin admin cookie sessions with an active internal Firebase service token,
  // attach the server-held admin Bearer token so Cloud Firestore enforces strict isAdmin() rules
  // without ever exposing admin Firebase credentials or tokens to the browser.
  if (isSameOriginRequest(req)) {
    const adminSession = getValidAdminSessionFromReq(req);
    if (adminSession && adminSession.authMethod !== 'firebase_client') {
      // Promote pending/degraded legacy session only when NOT using Firebase Client Auth.
      // Firebase Client Auth sessions strictly forward the browser's real ID token untouched.
      if (
        adminSession.firestoreAuthStatus !== 'ready' &&
        serverInternalAuthCache &&
        serverInternalAuthCache.idToken &&
        serverInternalAuthCache.expiresAt > Date.now() + 60_000
      ) {
        adminSession.firebaseIdToken = serverInternalAuthCache.idToken;
        adminSession.firebaseRefreshToken = serverInternalAuthCache.refreshToken;
        adminSession.firebaseUid = serverInternalAuthCache.uid;
        adminSession.firebaseTokenExp = serverInternalAuthCache.expiresAt;
        adminSession.firestoreAuthStatus = 'ready';
        adminSession.firebaseErrorCode = null;
        adminSession.adminDocStatus = 200;
      }

      const hasClientBearer = Boolean(
        typeof upstreamHeaders.authorization === 'string' &&
        upstreamHeaders.authorization.toLowerCase().startsWith('bearer ') &&
        upstreamHeaders.authorization.length > 20
      );

      if (!hasClientBearer && adminSession.firestoreAuthStatus === 'ready') {
        if (adminSession.firebaseIdToken && adminSession.firebaseTokenExp > Date.now() + 3 * 60 * 1000) {
          // Fast synchronous path — zero stream pause needed
          upstreamHeaders.authorization = `Bearer ${adminSession.firebaseIdToken}`;
        } else {
          // Pause incoming body while refreshing token; do NOT call req.resume() before req.pipe(upstream)
          req.pause();
          const adminToken = await getValidAdminFirebaseToken(adminSession);
          if (adminToken) {
            upstreamHeaders.authorization = `Bearer ${adminToken}`;
          }
        }
      }
    }
  }

  const upstream = https.request(
    {
      hostname: 'firestore.googleapis.com',
      port: 443,
      path: req.originalUrl,
      method: req.method,
      headers: upstreamHeaders,
      agent: FIRESTORE_PROXY_AGENT,
    },
    (upRes) => {
      res.status(upRes.statusCode || 502);
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('Cache-Control', 'no-cache, no-transform');

      for (const [key, val] of Object.entries(upRes.headers)) {
        const lower = key.toLowerCase();
        if (val !== undefined && !FIRESTORE_PROXY_SKIP_RES_HEADERS.has(lower)) {
          res.setHeader(key, val);
        }
      }
      res.flushHeaders();
      upRes.pipe(res);
    }
  );

  upstream.setTimeout(90_000, () => {
    upstream.destroy(new Error('firestore_upstream_timeout'));
  });

  upstream.on('error', (err) => {
    console.warn(`[firestore-proxy] upstream error (${req.method} ${req.path}): ${err?.message || err}`);
    if (!res.headersSent) {
      res.status(502).json({ error: { status: 'UNAVAILABLE', message: 'Firestore upstream unreachable.' } });
    } else if (!res.writableEnded) {
      res.end();
    }
  });

  res.on('close', () => {
    if (!res.writableEnded) {
      upstream.destroy();
    }
  });

  req.pipe(upstream);
}

// -----------------------------------------------------------------------------
// Express App Setup
// -----------------------------------------------------------------------------
async function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  const workflowDeps: OrderWorkflowDeps = {
    projectId: PROJECT_ID,
    databaseId: DATABASE_ID,
    inFlightOrderLocks,
    inFlightTelegramEvents,
    isRecentEvent,
    markEventSent,
    slaOverdueMs: SLA_OVERDUE_MS,
    fsTimestamp,
    encodeFsFields,
    firestoreRestGet,
    firestoreRestGetWithMeta,
    firestoreRestCommit,
    firestoreRestPatch,
    firestoreRestCreate,
    createTelegramLogIdempotent,
    getTelegramConfig,
    getCachedBotUsername,
    getBankPaymentSettings,
    getPublicStorePhone,
    appendOrderHistory,
    createAdminOrderActionUrls: (orderId: string) => createAdminActionUrlsForOrder(orderId, 'order'),
  };

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (req.secure || forwardedProto === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (
      req.path.startsWith('/api/') ||
      req.path === '/admin' ||
      req.path.startsWith('/admin/') ||
      req.path === '/login' ||
      req.path.startsWith('/login/') ||
      req.path === '/wishlist' ||
      req.path.startsWith('/wishlist/') ||
      req.path === '/track' ||
      req.path.startsWith('/track/')
    ) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    }
    next();
  });

  // ===========================================================================
  // 0) SAME-ORIGIN SCOPED CLOUD FIRESTORE TRANSPORT PROXY
  // Strictly limited to this project's Firestore database; Cloud Firestore enforces 100% of firestore.rules.
  // Mounted BEFORE express.json() so raw WebChannel streams pipe unmodified.
  // ===========================================================================
  app.all('/google.firestore.v1.Firestore/:rpc/channel', (req, res) => {
    if (req.originalUrl.includes('..') || /[\r\n\0]/.test(req.originalUrl)) {
      res.status(400).end();
      return;
    }
    const rpc = String(req.params.rpc || '');
    if (rpc !== 'Listen' && rpc !== 'Write') {
      res.status(404).end();
      return;
    }
    const dbParam = req.query.database;
    if (dbParam !== undefined && String(dbParam) !== EXPECTED_DB_RESOURCE) {
      res.status(403).end();
      return;
    }
    void proxyToCloudFirestore(req, res);
  });

  app.all(/^\/v1\/projects\/[^/]+\/databases\/[^/]+\/.*$/, (req, res) => {
    if (req.originalUrl.includes('..') || /[\r\n\0]/.test(req.originalUrl)) {
      res.status(400).end();
      return;
    }
    if (!req.path.startsWith(EXPECTED_V1_PREFIX)) {
      res.status(403).end();
      return;
    }
    void proxyToCloudFirestore(req, res);
  });

  app.use(express.json({ limit: '1mb' }));

  // ===========================================================================
  // 1) PASSWORD-ONLY ADMIN AUTH ROUTES (Phase 2 — Zero Google Sign-In)
  // ===========================================================================
  app.get('/api/admin/session', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = getValidAdminSessionFromReq(req);
    if (!session) {
      res.json({
        ok: true,
        configured: true,
        authenticated: false,
        authMethod: null,
        adminRole: null,
        expiresAt: null,
        firestoreAuthReady: false,
        firestoreAuthStatus: null,
        pendingFirebaseUid: null,
        firebaseErrorCode: null,
        adminDocStatus: null,
      });
      return;
    }

    if (session.authMethod === 'firebase_client') {
      const sessionToken = signAdminSessionToken(session.jti, session.expiresAt);
      res.json({
        ok: true,
        configured: true,
        authenticated: true,
        authMethod: 'firebase_client',
        adminRole: session.adminRole || 'admin',
        expiresAt: session.expiresAt,
        actorLabel: session.adminEmail || 'مدیر فروشگاه',
        sessionToken,
        firestoreAuthReady: false, // Browser AuthContext strictly verifies live auth.currentUser + admins/{uid}
        firestoreAuthStatus: 'requires_client_auth',
        firebaseUid: session.firebaseUid || null,
        pendingFirebaseUid: null,
        firebaseErrorCode: null,
        adminDocStatus: session.adminDocStatus ?? 200,
      });
      return;
    }

    // Legacy password-only server session (retained only for server-side media/health compatibility;
    // browser Firestore admin operations require real Firebase Client Auth).
    const now = Date.now();
    if (
      session.firestoreAuthStatus !== 'ready' &&
      now - (session.lastFirestoreRetryAt || 0) >= 5000
    ) {
      session.lastFirestoreRetryAt = now;
      const retry = await signInInternalFirebaseAdmin();
      session.firestoreAuthStatus = retry.status;
      session.firebaseErrorCode = retry.firebaseErrorCode || null;
      session.adminDocStatus = retry.adminDocStatus ?? null;
      if (retry.ok && retry.idToken && retry.uid && retry.expiresAt) {
        session.firebaseIdToken = retry.idToken;
        session.firebaseRefreshToken = retry.refreshToken || '';
        session.firebaseUid = retry.uid;
        session.firebaseTokenExp = retry.expiresAt;
        serverInternalAuthCache = {
          idToken: retry.idToken,
          refreshToken: retry.refreshToken || '',
          uid: retry.uid,
          expiresAt: retry.expiresAt,
        };
      } else if (retry.uid) {
        session.firebaseUid = retry.uid;
      }
    }

    const sessionToken = signAdminSessionToken(session.jti, session.expiresAt);
    res.json({
      ok: true,
      configured: true,
      authenticated: true,
      authMethod: 'password_legacy',
      adminRole: null,
      expiresAt: session.expiresAt,
      actorLabel: 'مدیر فروشگاه',
      sessionToken,
      firestoreAuthReady: false,
      firestoreAuthStatus: 'requires_client_auth',
      firebaseUid: null,
      pendingFirebaseUid: session.firebaseUid || null,
      firebaseErrorCode: session.firebaseErrorCode || null,
      adminDocStatus: session.adminDocStatus ?? null,
    });
  });

  // Exchanges a verified real Firebase Client Auth ID token (provider=password + active admins/{uid})
  // for the HttpOnly server admin session cookie used by server-side routes (Cloudinary, Telegram, receipts).
  // Never exposes any server secrets or passwords to the browser.
  app.post('/api/admin/firebase-session', requireCsrfProtection, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const ip = getClientIp(req);
    const rateKey = `admin-fb-session:${ip}`;
    const preCheck = adminLoginLimiter.check(rateKey);
    if (!preCheck.allowed) {
      res.status(429).json({
        ok: false,
        error: 'locked',
        retryAfterSec: preCheck.retryAfterSec,
        message: 'تعداد تلاش‌های ناموفق بیش از حد مجاز بوده است. لطفاً چند دقیقه بعد دوباره تلاش کنید.',
      });
      return;
    }

    const bearer = extractBearer(req);
    const idToken = bearer || String(req.body?.idToken || '').trim();
    if (!idToken) {
      res.status(401).json({
        ok: false,
        error: 'missing_firebase_token',
        message: 'توکن احراز هویت Firebase Auth ارسال نشده است.',
      });
      return;
    }

    let verified: VerifiedFirebaseUser;
    try {
      verified = await verifyFirebaseIdToken(idToken);
    } catch (err) {
      adminLoginLimiter.hit(rateKey);
      res.status(401).json({
        ok: false,
        error: err instanceof Error ? err.message : 'invalid_firebase_token',
        message: 'توکن Firebase Auth نامعتبر یا منقضی شده است.',
      });
      return;
    }

    if (verified.isAnonymous || verified.provider !== 'password') {
      res.status(403).json({
        ok: false,
        error: 'unsupported_provider',
        message: 'ورود مدیر فقط با حساب ایمیل و رمز عبور Firebase Auth مجاز است.',
      });
      return;
    }

    // Verify admins/{uid} strictly using the caller's own Firebase ID token against the dedicated DB
    const adminDoc = await firestoreRestGet(`admins/${encodeURIComponent(verified.uid)}`, verified.token);
    const roleCheck = validateAdminDocForRules(adminDoc.status, adminDoc.data);
    if (!roleCheck.ok) {
      res.status(403).json({
        ok: false,
        error: roleCheck.firebaseErrorCode || 'admin_forbidden',
        adminDocStatus: adminDoc.status,
        uid: verified.uid,
        message: 'حساب واردشده در کالکشن admins با وضعیت فعال و نقش admin/owner ثبت نشده است.',
      });
      return;
    }

    adminLoginLimiter.reset(rateKey);
    pruneExpiredSessions();

    const rawRole = String(adminDoc.data?.role || 'admin').trim();
    const rawEmail = String(adminDoc.data?.email || '').trim();
    const jti = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    const expiresAt = now + ADMIN_SESSION_TTL_MS;

    const record: AdminSessionRecord = {
      jti,
      createdAt: now,
      expiresAt,
      authMethod: 'firebase_client',
      adminRole: rawRole,
      adminEmail: rawEmail,
      firebaseIdToken: '',
      firebaseRefreshToken: '',
      firebaseUid: verified.uid,
      firebaseTokenExp: 0,
      firestoreAuthStatus: 'ready',
      firebaseErrorCode: null,
      adminDocStatus: 200,
      lastFirestoreRetryAt: now,
    };

    adminSessions.set(jti, record);
    const signedCookie = signAdminSessionToken(jti, expiresAt);
    setAdminSessionCookie(req, res, signedCookie);

    res.json({
      ok: true,
      authenticated: true,
      authMethod: 'firebase_client',
      adminRole: rawRole,
      expiresAt,
      actorLabel: rawEmail || 'مدیر فروشگاه',
      sessionToken: signedCookie,
      firebaseUid: verified.uid,
      adminDocStatus: 200,
    });
  });

  app.post('/api/admin/login', requireCsrfProtection, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const expected = getAdminLoginPassword();
    if (!expected) {
      res.status(503).json({
        ok: false,
        error: 'admin_password_not_configured',
        message:
          'رمز ورود مدیریت (ADMIN_LOGIN_PASSWORD) هنوز روی سرور تنظیم نشده است. لطفاً ابتدا رمز مدیریت را در تنظیمات محرمانه سرور (Secrets) ثبت کنید.',
      });
      return;
    }

    const ip = getClientIp(req);
    const rateKey = `admin-login:${ip}`;
    const preCheck = adminLoginLimiter.check(rateKey);
    if (!preCheck.allowed) {
      res.status(429).json({
        ok: false,
        error: 'locked',
        retryAfterSec: preCheck.retryAfterSec,
        message: 'تعداد تلاش‌های ناموفق بیش از حد مجاز بوده است. لطفاً ۱۰ دقیقه دیگر دوباره تلاش کنید.',
      });
      return;
    }

    const password = String(req.body?.password || '').trim();
    if (!password) {
      res.status(400).json({
        ok: false,
        error: 'empty_password',
        message: 'لطفاً رمز ورود مدیریت را وارد کنید.',
      });
      return;
    }

    if (!timingSafeCompareStrings(password, expected)) {
      const hit = adminLoginLimiter.hit(rateKey);
      if (!hit.allowed) {
        res.status(429).json({
          ok: false,
          error: 'locked',
          remainingAttempts: 0,
          retryAfterSec: hit.retryAfterSec,
          message: 'تعداد تلاش‌های ناموفق به حد مجاز (۵ بار) رسید. دسترسی ورود به‌صورت موقت برای ۱۰ دقیقه محدود شد.',
        });
        return;
      }
      res.status(401).json({
        ok: false,
        error: 'invalid_password',
        remainingAttempts: hit.remaining,
        message: `رمز ورود مدیریت نادرست است. (${hit.remaining} تلاش باقی‌مانده)`,
      });
      return;
    }

    // Valid password -> reset limiter & create revocable server-side session
    adminLoginLimiter.reset(rateKey);
    pruneExpiredSessions();

    const fbAdmin = await signInInternalFirebaseAdmin();
    const jti = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    const expiresAt = now + ADMIN_SESSION_TTL_MS;

    const record: AdminSessionRecord = {
      jti,
      createdAt: now,
      expiresAt,
      firebaseIdToken: fbAdmin.ok && fbAdmin.idToken ? fbAdmin.idToken : '',
      firebaseRefreshToken: fbAdmin.ok && fbAdmin.refreshToken ? fbAdmin.refreshToken : '',
      firebaseUid: fbAdmin.uid || '',
      firebaseTokenExp: fbAdmin.ok && fbAdmin.expiresAt ? fbAdmin.expiresAt : 0,
      firestoreAuthStatus: fbAdmin.status,
      firebaseErrorCode: fbAdmin.firebaseErrorCode || null,
      adminDocStatus: fbAdmin.adminDocStatus ?? null,
      lastFirestoreRetryAt: now,
    };

    if (fbAdmin.ok && fbAdmin.idToken && fbAdmin.uid && fbAdmin.expiresAt) {
      serverInternalAuthCache = {
        idToken: fbAdmin.idToken,
        refreshToken: fbAdmin.refreshToken || '',
        uid: fbAdmin.uid,
        expiresAt: fbAdmin.expiresAt,
      };
    }

    adminSessions.set(jti, record);
    const signedCookie = signAdminSessionToken(jti, expiresAt);
    setAdminSessionCookie(req, res, signedCookie);

    const ready = record.firestoreAuthStatus === 'ready';
    res.json({
      ok: true,
      authenticated: true,
      expiresAt,
      actorLabel: 'مدیر فروشگاه',
      sessionToken: signedCookie,
      firestoreAuthReady: ready,
      firestoreAuthStatus: record.firestoreAuthStatus,
      firebaseUid: ready ? record.firebaseUid : null,
      pendingFirebaseUid: !ready && record.firestoreAuthStatus === 'not_in_admins_collection' ? (record.firebaseUid || null) : null,
      firebaseErrorCode: record.firebaseErrorCode || null,
      adminDocStatus: record.adminDocStatus ?? null,
    });
  });

  app.post('/api/admin/logout', requireCsrfProtection, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = getValidAdminSessionFromReq(req);
    if (session) {
      adminSessions.delete(session.jti);
    }
    clearAdminSessionCookie(req, res);
    res.json({ ok: true, authenticated: false });
  });

  // ===========================================================================
  // ADMIN ALLOWLIST MANAGEMENT (strictly verifies caller Firebase ID Token)
  // On Starter Tier (no Cloud IAM / Admin SDK), listing works with caller token
  // while email->UID lookup and admins/{uid} writes return honest 501 guidance
  // without ever loosening firestore.rules or faking success.
  // ===========================================================================
  async function verifyCallerAdminBearer(
    req: express.Request
  ): Promise<
    | { ok: true; uid: string; token: string; role: string }
    | { ok: false; status: number; error: string; message: string }
  > {
    const bearer = extractBearer(req);
    if (!bearer) {
      return {
        ok: false,
        status: 401,
        error: 'missing_firebase_token',
        message: 'برای دسترسی به مدیریت مدیران، توکن احراز هویت Firebase Auth الزامی است.',
      };
    }
    let verified: VerifiedFirebaseUser;
    try {
      verified = await verifyFirebaseIdToken(bearer);
    } catch (err) {
      return {
        ok: false,
        status: 401,
        error: err instanceof Error ? err.message : 'invalid_firebase_token',
        message: 'توکن Firebase Auth نامعتبر یا منقضی شده است.',
      };
    }
    if (verified.isAnonymous || verified.provider !== 'password') {
      return {
        ok: false,
        status: 403,
        error: 'unsupported_provider',
        message: 'فقط مدیران احراز‌شده با ایمیل و رمز عبور مجاز به مدیریت مدیران هستند.',
      };
    }
    const adminDoc = await firestoreRestGet(`admins/${encodeURIComponent(verified.uid)}`, verified.token);
    const roleCheck = validateAdminDocForRules(adminDoc.status, adminDoc.data);
    if (!roleCheck.ok) {
      return {
        ok: false,
        status: 403,
        error: roleCheck.firebaseErrorCode || 'admin_forbidden',
        message: 'حساب فعلی دسترسی فعال مدیریتی در کالکشن admins ندارد.',
      };
    }
    return {
      ok: true,
      uid: verified.uid,
      token: verified.token,
      role: String(adminDoc.data?.role || 'admin'),
    };
  }

  function mapAdminDocs(docs: Array<Record<string, unknown>>): AdminEntrySummary[] {
    return docs
      .map((d) => ({
        uid: String(d.id || '').trim(),
        email: String(d.email || '').trim(),
        role: String(d.role || 'admin').trim(),
        active: d.active === true,
      }))
      .filter((a) => Boolean(a.uid));
  }

  app.get('/api/admin/admins', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const caller = await verifyCallerAdminBearer(req);
    if (!caller.ok) {
      res.status(caller.status).json({ ok: false, error: caller.error, message: caller.message });
      return;
    }

    const listRes = await firestoreRestListDocs('admins', caller.token, 100, 2);
    if (!listRes.ok) {
      res.status(listRes.status === 403 ? 403 : 502).json({
        ok: false,
        error: listRes.errorStatus || 'admins_list_failed',
        message: 'خواندن فهرست مدیران از Firestore ناموفق بود.',
      });
      return;
    }

    const admins = mapAdminDocs(listRes.docs);
    const activeCount = admins.filter(isActiveAdminEntry).length;
    res.json({
      ok: true,
      admins,
      activeCount,
      callerUid: caller.uid,
      serverWriteCapability: {
        available: false,
        reason: 'starter_tier_no_iam',
        firebaseProjectId: PROJECT_ID,
        firestoreDatabaseId: DATABASE_ID,
      },
    });
  });

  app.post('/api/admin/admins', requireCsrfProtection, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const caller = await verifyCallerAdminBearer(req);
    if (!caller.ok) {
      res.status(caller.status).json({ ok: false, error: caller.error, message: caller.message });
      return;
    }

    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!isValidAdminEmail(email)) {
      res.status(400).json({
        ok: false,
        error: 'invalid_email',
        message: 'لطفاً یک ایمیل معتبر وارد کنید.',
      });
      return;
    }

    res.status(501).json({
      ok: false,
      error: 'starter_tier_iam_unavailable',
      message: STARTER_TIER_ADMIN_MGMT_MESSAGE,
      consoleGuide: {
        firebaseProjectId: PROJECT_ID,
        firestoreDatabaseId: DATABASE_ID,
        authUsersUrl: `https://console.firebase.google.com/project/${PROJECT_ID}/authentication/users`,
        adminsCollectionUrl: `https://console.firebase.google.com/project/${PROJECT_ID}/firestore/databases/${DATABASE_ID}/data/~2Fadmins`,
        documentPreview: {
          active: true,
          role: 'admin',
          email,
        },
      },
    });
  });

  app.patch('/api/admin/admins/:uid/status', requireCsrfProtection, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const caller = await verifyCallerAdminBearer(req);
    if (!caller.ok) {
      res.status(caller.status).json({ ok: false, error: caller.error, message: caller.message });
      return;
    }

    const targetUid = String(req.params.uid || '').trim();
    if (!isValidAdminUid(targetUid)) {
      res.status(400).json({
        ok: false,
        error: 'invalid_uid',
        message: 'شناسه کاربر (UID) نامعتبر است.',
      });
      return;
    }

    if (typeof req.body?.active !== 'boolean') {
      res.status(400).json({
        ok: false,
        error: 'invalid_active_flag',
        message: 'مقدار active باید بولی (true/false) باشد.',
      });
      return;
    }

    const nextActive = req.body.active;
    const listRes = await firestoreRestListDocs('admins', caller.token, 100, 2);
    if (!listRes.ok) {
      res.status(listRes.status === 403 ? 403 : 502).json({
        ok: false,
        error: listRes.errorStatus || 'admins_list_failed',
        message: 'خواندن فهرست فعلی مدیران از Firestore ناموفق بود.',
      });
      return;
    }

    const admins = mapAdminDocs(listRes.docs);
    if (!nextActive) {
      const policy = evaluateAdminDeactivationPolicy({
        callerUid: caller.uid,
        targetUid,
        admins,
      });
      if (!policy.ok) {
        res.status(policy.status).json({
          ok: false,
          error: policy.error,
          message: policy.message,
        });
        return;
      }
    }

    res.status(501).json({
      ok: false,
      error: 'starter_tier_iam_unavailable',
      message: STARTER_TIER_ADMIN_MGMT_MESSAGE,
    });
  });

  // Live Firestore Admin Diagnostic (Part A — surfaces real Firebase/Rules errors without exposing secrets)
  app.get('/api/admin/firestore-diagnostic', requireAdminSession, async (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { transport } = extractAdminSessionTokenWithTransport(req);
    const hasAdminFirebaseEmail = Boolean(String(process.env.ADMIN_FIREBASE_EMAIL || '').trim());
    const hasAdminFirebasePassword = Boolean(String(process.env.ADMIN_FIREBASE_PASSWORD || '').trim());

    const liveSignIn = await signInInternalFirebaseAdmin();
    if (req.adminSession) {
      req.adminSession.firestoreAuthStatus = liveSignIn.status;
      req.adminSession.firebaseErrorCode = liveSignIn.firebaseErrorCode || null;
      req.adminSession.adminDocStatus = liveSignIn.adminDocStatus ?? null;
      req.adminSession.lastFirestoreRetryAt = Date.now();
      if (liveSignIn.ok && liveSignIn.idToken && liveSignIn.uid && liveSignIn.expiresAt) {
        req.adminSession.firebaseIdToken = liveSignIn.idToken;
        req.adminSession.firebaseRefreshToken = liveSignIn.refreshToken || '';
        req.adminSession.firebaseUid = liveSignIn.uid;
        req.adminSession.firebaseTokenExp = liveSignIn.expiresAt;
        serverInternalAuthCache = {
          idToken: liveSignIn.idToken,
          refreshToken: liveSignIn.refreshToken || '',
          uid: liveSignIn.uid,
          expiresAt: liveSignIn.expiresAt,
        };
      } else if (liveSignIn.uid) {
        req.adminSession.firebaseUid = liveSignIn.uid;
      }
    }

    let productsCheck = { ok: false, status: 0, error: '' };
    let ordersCheck = { ok: false, status: 0, error: '' };
    let categoriesCheck = { ok: false, status: 0, error: '' };
    let paymentSettingsCheck = { ok: false, status: 0, error: '' };

    if (liveSignIn.ok && liveSignIn.idToken) {
      const [prodQ, ordQ, catQ, payGet] = await Promise.all([
        firestoreRestQuery('products', [], liveSignIn.idToken, 1),
        firestoreRestQuery('orders', [], liveSignIn.idToken, 1),
        firestoreRestQuery('categories', [], liveSignIn.idToken, 1),
        firestoreRestGet('storeSettings/payment', liveSignIn.idToken),
      ]);
      productsCheck = { ok: prodQ.ok, status: prodQ.status, error: prodQ.error || '' };
      ordersCheck = { ok: ordQ.ok, status: ordQ.status, error: ordQ.error || '' };
      categoriesCheck = { ok: catQ.ok, status: catQ.status, error: catQ.error || '' };
      paymentSettingsCheck = {
        ok: payGet.status === 200 || payGet.status === 404,
        status: payGet.status,
        error: payGet.errorMessage || '',
      };
    }

    const collections = {
      products: productsCheck,
      orders: ordersCheck,
      categories: categoriesCheck,
      paymentSettings: paymentSettingsCheck,
    };

    res.json({
      ok: Boolean(liveSignIn.ok && productsCheck.ok && ordersCheck.ok && categoriesCheck.ok),
      projectId: PROJECT_ID,
      databaseId: DATABASE_ID,
      sessionTransport: transport,
      // Top-level compatibility fields expected by Admin.jsx diagnostic panel
      firestoreAuthReady: Boolean(liveSignIn.ok),
      firestoreAuthStatus: liveSignIn.status,
      firebaseErrorCode: liveSignIn.firebaseErrorCode || null,
      uid: liveSignIn.uid || null,
      adminDocStatus: liveSignIn.adminDocStatus ?? null,
      collections,
      secrets: {
        hasAdminFirebaseEmail,
        hasAdminFirebasePassword,
      },
      auth: {
        status: liveSignIn.status,
        firebaseErrorCode: liveSignIn.firebaseErrorCode || null,
        uid: liveSignIn.uid || null,
        adminDocStatus: liveSignIn.adminDocStatus ?? null,
        adminDocExists: Boolean(liveSignIn.adminDocExists),
        adminDocActive: liveSignIn.adminDocActive ?? null,
        adminDocRole: liveSignIn.adminDocRole ?? null,
      },
      checks: collections,
    });
  });

  app.post('/api/admin/firestore-diagnostic/write-test', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const adminToken = req.adminSession ? await getValidAdminFirebaseToken(req.adminSession) : '';
    if (!adminToken) {
      res.status(503).json({
        ok: false,
        error: 'firestore_admin_not_ready',
        message: 'اتصال داخلی مدیریت به Firestore آماده نیست.',
      });
      return;
    }

    // Dedicated, uniquely prefixed diagnostic document ONLY — never touches real products, orders, settings, or admin docs.
    const testDocId = `diag_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    if (!/^diag_[0-9]+_[a-f0-9]{8}$/.test(testDocId)) {
      res.status(500).json({ ok: false, error: 'invalid_test_doc_id' });
      return;
    }
    const docPath = `telegramUpdates/${testDocId}`;
    const createRes = await firestoreRestCreate(
      docPath,
      { updateId: Date.now(), kind: 'diagnostic_write_test' },
      adminToken,
      ['createdAt']
    );
    const readRes = createRes.ok ? await firestoreRestGet(docPath, adminToken) : { status: 0, data: null };
    const readVerified = Boolean(readRes.status === 200 && readRes.data?.kind === 'diagnostic_write_test');
    // Only delete the exact diagnostic document created in this call
    const deleteRes =
      createRes.ok && testDocId.startsWith('diag_')
        ? await firestoreRestDelete(docPath, adminToken)
        : { ok: false, status: 0 };

    res.json({
      ok: Boolean(createRes.ok && readVerified && deleteRes.ok),
      docId: testDocId,
      docPath,
      create: { ok: createRes.ok, status: createRes.status, error: createRes.error || null },
      read: { ok: readVerified, status: readRes.status },
      delete: { ok: deleteRes.ok, status: deleteRes.status },
    });
  });

  // ===========================================================================
  // 1B) PRIVATE BANK PAYMENT SETTINGS (Admin-Only — /storeSettings/payment)
  // ===========================================================================
  app.get('/api/admin/payment-settings', requireAdminSession, async (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const adminToken = req.adminSession ? await getValidAdminFirebaseToken(req.adminSession) : '';
    if (!adminToken) {
      res.status(503).json({
        ok: false,
        error: 'firestore_admin_not_ready',
        message: 'برای مشاهده اطلاعات بانکی، ابتدا اتصال Firestore مدیریت باید فعال باشد.',
      });
      return;
    }
    const settings = await getBankPaymentSettings(adminToken);
    const payload = {
      cardNumber: settings.cardNumber,
      cardHolder: settings.cardHolder,
      bankName: settings.bankName,
      configured: settings.complete,
      updatedAt: settings.updatedAt,
    };
    res.json({ ok: true, complete: settings.complete, ...payload, data: payload });
  });

  app.put('/api/admin/payment-settings', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const adminToken = req.adminSession ? await getValidAdminFirebaseToken(req.adminSession) : '';
    if (!adminToken) {
      res.status(503).json({
        ok: false,
        error: 'firestore_admin_not_ready',
        message: 'اتصال مدیریت به Firestore آماده نیست.',
      });
      return;
    }

    const cardNumber = normalizeBankCardNumber(String(req.body?.cardNumber || ''));
    const cardHolder = String(req.body?.cardHolder || '').trim();
    const bankName = String(req.body?.bankName || '').trim();

    if (cardNumber.length !== 16) {
      res.status(400).json({
        ok: false,
        error: 'invalid_card_number',
        message: 'شماره کارت بانکی باید دقیقاً ۱۶ رقم باشد.',
      });
      return;
    }
    if (cardHolder.length < 2 || cardHolder.length > 120) {
      res.status(400).json({
        ok: false,
        error: 'invalid_card_holder',
        message: 'نام صاحب کارت را به‌درستی وارد کنید.',
      });
      return;
    }
    if (bankName.length < 2 || bankName.length > 80) {
      res.status(400).json({
        ok: false,
        error: 'invalid_bank_name',
        message: 'نام بانک را به‌درستی وارد کنید.',
      });
      return;
    }

    const saved = await firestoreRestSet(
      'storeSettings/payment',
      { cardNumber, cardHolder, bankName },
      adminToken,
      ['updatedAt']
    );
    if (!saved.ok) {
      res.status(502).json({
        ok: false,
        error: 'payment_settings_save_failed',
        message: `ذخیره اطلاعات بانکی در Firestore ناموفق بود (کد ${saved.status}).`,
      });
      return;
    }

    const updatedAt = new Date().toISOString();
    const payload = {
      cardNumber,
      cardHolder,
      bankName,
      configured: true,
      updatedAt,
    };
    res.json({
      ok: true,
      complete: true,
      ...payload,
      data: payload,
    });
  });

  // ===========================================================================
  // 1C) PRIVATE RECEIPT IMAGE PROXY (Admin-Only, Zero Public URL!)
  // ===========================================================================
  app.get('/api/admin/receipts/:orderId/image', requireAdminSession, async (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const orderId = String(req.params.orderId || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, error: 'invalid_order_id' });
      return;
    }

    const adminToken = req.adminSession ? await getValidAdminFirebaseToken(req.adminSession) : '';
    if (!adminToken) {
      res.status(503).json({ ok: false, error: 'firestore_admin_not_ready' });
      return;
    }

    const { status, data: order } = await firestoreRestGet(`orders/${encodeURIComponent(orderId)}`, adminToken);
    if (status !== 200 || !order) {
      res.status(404).json({ ok: false, error: 'order_not_found' });
      return;
    }

    const publicId = order.receiptPublicId ? String(order.receiptPublicId) : '';
    const format = order.receiptFormat ? String(order.receiptFormat) : 'jpg';
    const telegramFileId = order.receiptTelegramFileId ? String(order.receiptTelegramFileId) : '';
    if (!publicId && !telegramFileId) {
      res.status(404).json({ ok: false, error: 'receipt_not_found' });
      return;
    }

    const fetched = await fetchPrivateReceiptBytes({ publicId, format, telegramFileId });
    if (!fetched.ok || !fetched.buffer) {
      res.status(502).json({ ok: false, error: fetched.error || 'receipt_fetch_failed' });
      return;
    }

    res.setHeader('Content-Type', fetched.mimeType || 'image/jpeg');
    res.send(fetched.buffer);
  });

  // Admin-only: returns latest receipt proof analysis, duplicate/reused-ref flags, and field comparison
  app.get('/api/admin/payments/:orderId/proof', requireAdminSession, async (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const orderId = String(req.params.orderId || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, error: 'invalid_order_id' });
      return;
    }

    const adminToken = req.adminSession ? await getValidAdminFirebaseToken(req.adminSession) : '';
    if (!adminToken) {
      res.status(503).json({ ok: false, error: 'firestore_admin_not_ready' });
      return;
    }

    const { status, data: order } = await firestoreRestGet(`orders/${encodeURIComponent(orderId)}`, adminToken);
    if (status !== 200 || !order) {
      res.status(404).json({ ok: false, error: 'order_not_found' });
      return;
    }

    const proofId = order.paymentProofId ? String(order.paymentProofId).trim() : '';
    if (!proofId || !/^[a-zA-Z0-9_\-]{1,128}$/.test(proofId)) {
      res.json({ ok: true, hasProof: false, proof: null });
      return;
    }

    const proofRes = await firestoreRestGet(`paymentReceipts/${encodeURIComponent(proofId)}`, adminToken);
    if (proofRes.status !== 200 || !proofRes.data) {
      res.json({ ok: true, hasProof: false, proof: null });
      return;
    }

    const p = proofRes.data;
    res.json({
      ok: true,
      hasProof: true,
      proof: {
        receiptId: p.receiptId || proofId,
        orderId: p.orderId || orderId,
        orderCode: p.orderCode || order.orderCode || '',
        status: p.status || PENDING_VERIFICATION_STATUS,
        riskLevel: p.riskLevel || 'low',
        ocrStatus: p.ocrStatus || 'unavailable',
        mimeType: p.mimeType || null,
        width: p.width ?? null,
        height: p.height ?? null,
        bytes: p.bytes ?? null,
        imageSha256: p.imageSha256 ? String(p.imageSha256) : null,
        isReceiptLike: typeof p.isReceiptLike === 'boolean' ? p.isReceiptLike : null,
        receiptCategory: p.receiptCategory || null,
        extractedAmountToman: p.extractedAmountToman ?? null,
        amountMatches: typeof p.amountMatches === 'boolean' ? p.amountMatches : null,
        destinationCardMatches: typeof p.destinationCardMatches === 'boolean' ? p.destinationCardMatches : null,
        destinationHolderMatches: typeof p.destinationHolderMatches === 'boolean' ? p.destinationHolderMatches : null,
        destinationBankMatches: typeof p.destinationBankMatches === 'boolean' ? p.destinationBankMatches : null,
        dateWithinOrderWindow: typeof p.dateWithinOrderWindow === 'boolean' ? p.dateWithinOrderWindow : null,
        orderExpired: Boolean(p.orderExpired),
        txRefNormalized: p.txRefNormalized ? String(p.txRefNormalized) : '',
        duplicateMatchOrderIds: Array.isArray(p.duplicateMatchOrderIds) ? p.duplicateMatchOrderIds : [],
        reusedTxRefOrderIds: Array.isArray(p.reusedTxRefOrderIds) ? p.reusedTxRefOrderIds : [],
        flagCodes: Array.isArray(p.flagCodes) ? p.flagCodes : [],
        flagMessagesFa: Array.isArray(p.flagMessagesFa) ? p.flagMessagesFa : [],
        bankCreditVerified: Boolean(p.bankCreditVerified),
        requiresManualVerification: p.requiresManualVerification !== false,
        reviewedAt: p.reviewedAt || null,
        reviewedByUid: p.reviewedByUid || null,
        reviewDecision: p.reviewDecision || null,
        reviewNote: p.reviewNote || null,
        createdAt: p.createdAt || null,
      },
    });
  });

  // ===========================================================================
  // 2) MEDIA ROUTES — CLOUDINARY (Primary & Active) + CLOUDFLARE R2 (Optional / Inactive)
  //    Strictly protected by Password-Only Admin Session + CSRF header.
  // ===========================================================================
  app.get('/api/media/status', (_req, res) => {
    const cloud = getCloudinaryConfig();
    const r2 = getR2Config();
    const primaryProvider = getPrimaryStorageProvider();
    const r2Requested = String(process.env.STORAGE_PROVIDER || '').trim().toLowerCase() === 'r2';
    const r2Active = primaryProvider === 'r2';

    res.json({
      ok: true,
      provider: primaryProvider,
      primaryProvider,
      configured: r2Active ? r2.configured : cloud.configured,
      ready: r2Active ? r2.ready : cloud.ready,
      cloudNameFormatValid: r2Active ? true : cloud.cloudNameFormatValid,
      issueCode: r2Active ? r2.issueCode : cloud.issueCode,
      issueMessageFa: r2Active ? r2.issueMessageFa : cloud.issueMessageFa,
      legacyCloudinaryConfigured: cloud.configured,
      r2: {
        enabled: r2Requested && r2.ready,
        active: r2Active,
        optional: true,
        pausedReason: 'requires_international_payment_optional',
        configured: r2.configured,
        ready: r2.ready,
        bucket: r2.bucket,
        publicBaseUrlMode: r2.publicBaseUrlMode,
      },
      maxFileSizeBytes: MAX_FILE_SIZE_BYTES,
      allowedMimeTypes: Array.from(ALLOWED_MIME_TYPES),
    });
  });

  app.post(
    '/api/media/upload',
    requireCsrfProtection,
    requireAdminSession,
    (req, res, next) => {
      upload.single('file')(req, res, (err) => {
        if (err) {
          if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
            res.status(400).json({
              ok: false,
              error: 'file_too_large',
              message: 'حجم فایل تصویر بیش از ۵ مگابایت است.',
            });
            return;
          }
          res.status(400).json({
            ok: false,
            error: 'upload_parse_error',
            message: 'دریافت فایل تصویر ناموفق بود.',
          });
          return;
        }
        next();
      });
    },
    async (req, res) => {
      const scopeCheck = assertPublicMediaScope(String(req.body?.scope || 'products'));
      if (!scopeCheck.ok) {
        res.status(400).json({
          ok: false,
          error: scopeCheck.error,
          message: scopeCheck.message,
        });
        return;
      }

      const file = req.file;
      if (!file || !file.buffer?.length) {
        res.status(400).json({
          ok: false,
          error: 'missing_file',
          message: 'فایل تصویری ارسال نشده است.',
        });
        return;
      }

      const detectedMime = detectStrictImageMime(file.buffer);
      const declaredMime = String(file.mimetype || '').toLowerCase();
      const declaredOk =
        !declaredMime ||
        declaredMime === 'application/octet-stream' ||
        ALLOWED_DECLARED_MIME_TYPES.has(declaredMime);
      if (!declaredOk || !detectedMime || !ALLOWED_MIME_TYPES.has(detectedMime)) {
        res.status(400).json({
          ok: false,
          error: 'invalid_file_type',
          message: 'فرمت فایل مجاز نیست. فقط تصاویر واقعی JPG، PNG، WebP و AVIF پذیرفته می‌شوند.',
        });
        return;
      }

      const primaryProvider = getPrimaryStorageProvider();
      if (primaryProvider === 'r2') {
        const r2 = getR2Config();
        const uploaded = await uploadBufferToR2({
          cfg: r2,
          buffer: file.buffer,
          detectedMime,
          scope: scopeCheck.scope,
        });
        if (!uploaded.ok) {
          console.warn(`[media/r2] upload failed (scope=${scopeCheck.scope}): ${uploaded.error}`);
          res.status(uploaded.status && uploaded.status >= 400 && uploaded.status < 600 ? uploaded.status : 502).json({
            ok: false,
            provider: 'r2',
            error: uploaded.error,
            message: uploaded.message,
          });
          return;
        }
        res.json({
          ok: true,
          provider: 'r2',
          url: uploaded.url,
          publicId: uploaded.publicId,
          key: uploaded.key,
          width: null,
          height: null,
          format: uploaded.format,
          bytes: uploaded.bytes,
          cacheControl: uploaded.cacheControl,
        });
        return;
      }

      // Default Primary Provider: Cloudinary
      const cloud = getCloudinaryConfig();
      const uploaded = await uploadBufferToCloudinary({
        cfg: cloud,
        buffer: file.buffer,
        detectedMime,
        scope: scopeCheck.scope,
      });
      if (!uploaded.ok) {
        console.warn(`[media/cloudinary] upload failed (scope=${scopeCheck.scope}): ${uploaded.error}`);
        res.status(uploaded.status).json({
          ok: false,
          provider: 'cloudinary',
          error: uploaded.error,
          message: uploaded.message,
        });
        return;
      }

      res.json({
        ok: true,
        provider: 'cloudinary',
        url: uploaded.url,
        publicId: uploaded.publicId,
        width: uploaded.width,
        height: uploaded.height,
        format: uploaded.format,
        bytes: uploaded.bytes,
      });
    }
  );

  app.post('/api/media/delete', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const rawId = String(req.body?.publicId || '').trim();
    const parsed = parseMediaIdentifier(rawId);
    if (!parsed.provider || !parsed.key) {
      res.status(400).json({
        ok: false,
        error: 'invalid_public_id',
        message: 'شناسه تصویر برای حذف معتبر نیست.',
      });
      return;
    }

    // Fail-closed reference check: never delete an asset still referenced by live products, categories, or storeSettings/main
    const authRes = await ensureFreshVerifiedAdminToken(req.adminSession);
    if (!authRes.ok) {
      res.status(503).json({
        ok: false,
        error: 'media_ref_check_unavailable',
        message: 'بررسی عدم استفاده از تصویر در دیتابیس ممکن نیست؛ حذف موقتاً متوقف شد.',
      });
      return;
    }
    try {
      const [prodList, catList, storeDoc] = await Promise.all([
        firestoreRestListDocs('products', authRes.token, 300, 5),
        firestoreRestListDocs('categories', authRes.token, 200, 3),
        firestoreRestGet('storeSettings/main', authRes.token),
      ]);
      if (!prodList.ok || !catList.ok || (storeDoc.status !== 200 && storeDoc.status !== 404)) {
        res.status(503).json({
          ok: false,
          error: 'media_ref_check_failed',
          message: 'خطا در بررسی ارجاعات تصویر در دیتابیس؛ برای حفظ تصاویر فعال، حذف انجام نشد.',
        });
        return;
      }
      const targets = new Set([rawId, parsed.key].filter(Boolean));
      const matchesPid = (val: unknown) => {
        const s = String(val || '').trim();
        return Boolean(s && targets.has(s));
      };
      const isReferenced =
        prodList.docs.some((p) => {
          const assets = Array.isArray(p.imageAssets) ? p.imageAssets : [];
          return assets.some((a: unknown) => a && typeof a === 'object' && matchesPid((a as Record<string, unknown>).publicId));
        }) ||
        catList.docs.some((c) => matchesPid(c.imagePublicId)) ||
        (storeDoc.status === 200 && matchesPid(storeDoc.data?.heroImagePublicId));

      if (isReferenced) {
        res.json({
          ok: true,
          skipped: true,
          reason: 'still_referenced',
          provider: parsed.provider,
          message: 'این تصویر هنوز در یک محصول، دسته‌بندی یا تنظیمات فروشگاه استفاده می‌شود و حذف نشد.',
        });
        return;
      }
    } catch {
      res.status(503).json({
        ok: false,
        error: 'media_ref_check_error',
        message: 'خطا در بررسی ارجاعات تصویر؛ برای جلوگیری از حذف فایل فعال، عملیات متوقف شد.',
      });
      return;
    }

    if (parsed.provider === 'r2') {
      const r2 = getR2Config();
      if (!r2.ready) {
        res.status(503).json({
          ok: false,
          provider: 'r2',
          error: r2.issueCode || 'r2_not_configured',
          message: r2.issueMessageFa || 'تنظیمات Cloudflare R2 روی سرور انجام نشده است.',
        });
        return;
      }
      const del = await deleteObjectFromR2({ cfg: r2, objectKey: parsed.key });
      if (!del.ok) {
        res.status(502).json({
          ok: false,
          provider: 'r2',
          error: del.error || 'r2_delete_failed',
          message: 'حذف تصویر از Cloudflare R2 ناموفق بود.',
        });
        return;
      }
      res.json({ ok: true, provider: 'r2', result: del.result || 'deleted' });
      return;
    }

    // Legacy Cloudinary deletion compatibility
    const cfg = getCloudinaryConfig();
    if (!cfg.configured) {
      res.status(503).json({
        ok: false,
        provider: 'cloudinary',
        error: 'cloudinary_not_configured',
        message: 'تنظیمات Cloudinary برای حذف فایل قدیمی روی سرور انجام نشده است.',
      });
      return;
    }
    const del = await destroyCloudinaryPublicId(parsed.key);
    if (!del.ok) {
      res.status(502).json({
        ok: false,
        provider: 'cloudinary',
        error: 'cloudinary_delete_failed',
        message: del.error || 'حذف تصویر قدیمی از Cloudinary ناموفق بود.',
      });
      return;
    }
    res.json({ ok: true, provider: 'cloudinary', result: del.result || 'ok' });
  });

  // Admin-only READ-ONLY DRY-RUN migration planner (never modifies or deletes live media/docs)
  app.get('/api/admin/media/migration-plan', requireAdminSession, async (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const authRes = await ensureFreshVerifiedAdminToken(req.adminSession);
    if (!authRes.ok) {
      res.status(503).json({
        ok: false,
        error: authRes.error,
        message: 'اتصال احراز هویت مدیر به Firestore آماده نیست.',
      });
      return;
    }
    const [prodRes, catRes, storeRes] = await Promise.all([
      firestoreRestListDocs('products', authRes.token, 300, 5),
      firestoreRestListDocs('categories', authRes.token, 200, 3),
      firestoreRestGet('storeSettings/main', authRes.token),
    ]);
    if (!prodRes.ok) {
      res.status(prodRes.status === 403 ? 403 : 502).json({
        ok: false,
        error: 'migration_scan_failed',
        message: 'خواندن فهرست محصولات برای تهیه گزارش مهاجرت ناموفق بود.',
      });
      return;
    }
    const r2 = getR2Config();
    const plan = buildDryRunMigrationPlan({
      r2Ready: r2.ready,
      publicBaseUrlMode: r2.publicBaseUrlMode,
      products: prodRes.docs,
      categories: catRes.ok ? catRes.docs : [],
      storeMain: storeRes.status === 200 ? storeRes.data : null,
    });
    res.json({ ok: true, ...plan });
  });

  // Admin-only live R2 probe self-test (kept inactive/optional unless STORAGE_PROVIDER=r2 with real credentials)
  app.post('/api/admin/media/verify-r2', requireCsrfProtection, requireAdminSession, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const r2 = getR2Config();
    if (!r2.ready) {
      res.status(503).json({
        ok: false,
        provider: 'r2',
        optional: true,
        disabled: true,
        bucket: r2.bucket,
        error: 'r2_disabled_optional',
        message: 'Cloudflare R2 به‌صورت اختیاری غیرفعال است و سرویس اصلی اکنون Cloudinary است.',
      });
      return;
    }
    const result = await verifyR2Connectivity({ cfg: r2 });
    res.status(result.ok ? 200 : 502).json({
      provider: 'r2',
      ...result,
    });
  });

  // Admin-only gradual Cloudinary -> R2 batch copy (paused/inactive unless STORAGE_PROVIDER=r2 with real credentials)
  app.post('/api/admin/media/migrate-batch', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const r2Requested = String(process.env.STORAGE_PROVIDER || '').trim().toLowerCase() === 'r2';
    const r2 = getR2Config();
    if (!r2Requested || !r2.ready) {
      res.status(503).json({
        ok: false,
        provider: 'r2',
        optional: true,
        disabled: true,
        bucket: r2.bucket,
        error: 'r2_migration_paused',
        message: 'مهاجرت به Cloudflare R2 متوقف شده و غیرفعال است؛ تصاویر بدون تغییر روی Cloudinary باقی می‌مانند.',
      });
      return;
    }
    const authRes = await ensureFreshVerifiedAdminToken(req.adminSession);
    if (!authRes.ok) {
      res.status(503).json({
        ok: false,
        error: authRes.error,
        message: 'اتصال احراز هویت مدیر به Firestore آماده نیست.',
      });
      return;
    }
    const requestedLimit = Number(req.body?.limit);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(10, Math.floor(requestedLimit))) : 5;

    const [prodRes, catRes, storeRes] = await Promise.all([
      firestoreRestListDocs('products', authRes.token, 300, 5),
      firestoreRestListDocs('categories', authRes.token, 200, 3),
      firestoreRestGet('storeSettings/main', authRes.token),
    ]);
    if (!prodRes.ok) {
      res.status(prodRes.status === 403 ? 403 : 502).json({
        ok: false,
        error: 'migration_scan_failed',
        message: 'خواندن فهرست محصولات برای انتقال تصاویر ناموفق بود.',
      });
      return;
    }

    const result = await executeSafeMigrationBatch({
      cfg: r2,
      products: prodRes.docs,
      categories: catRes.ok ? catRes.docs : [],
      storeMain: storeRes.status === 200 ? storeRes.data : null,
      limit,
      patchDoc: (docPath, fields, serverTimestampFields) =>
        firestoreRestPatch(docPath, fields, authRes.token, serverTimestampFields),
    });

    res.status(result.ok ? 200 : 207).json({
      provider: 'r2',
      ...result,
    });
  });

  // ===========================================================================
  // 2.5) SAFE ADMIN PRODUCT DELETION (Order-History Protected + Variants & Dual-Provider Media Cleanup)
  // ===========================================================================
  app.delete(
    '/api/admin/products/:productId',
    requireCsrfProtection,
    requireAdminSession,
    async (req: AuthedRequest, res) => {
      const traceId = `del_${crypto.randomBytes(4).toString('hex')}`;
      const authRes = await ensureFreshVerifiedAdminToken(req.adminSession);
      const adminToken = authRes.ok ? authRes.token : '';
      const r2 = getR2Config();

      const result = await executeDeleteProduct(
        {
          databaseId: DATABASE_ID,
          firestoreRestGet,
          firestoreRestQuery,
          firestoreRestListDocs,
          firestoreRestPatch,
          firestoreRestDelete,
          isValidMediaPublicId: (pid) => Boolean(parseMediaIdentifier(pid).provider),
          deleteMediaAsset: async (pid) => {
            const parsed = parseMediaIdentifier(pid);
            if (!parsed.provider || !parsed.key) return { ok: false, error: 'invalid_public_id' };
            if (parsed.provider === 'r2') {
              const del = await deleteObjectFromR2({ cfg: r2, objectKey: parsed.key });
              return { ok: del.ok, provider: 'r2', error: del.error };
            }
            const del = await destroyCloudinaryPublicId(parsed.key);
            return { ok: del.ok, provider: 'cloudinary', error: del.error };
          },
        },
        {
          productId: String(req.params.productId || ''),
          adminToken,
          traceId,
        }
      );

      res.status(result.httpStatus).json(result.body);
    }
  );

  // ===========================================================================
  // 2.5) SERVER-SIDE AI SIZE RECOMMENDATION (Grounded in real chart & stock)
  // ===========================================================================
  app.post('/api/size/recommend', async (req, res) => {
    const ip = getClientIp(req);
    const rate = sizeRecommendLimiter.hit(`size:${ip}`);
    if (!rate.allowed) {
      res.status(429).json({
        ok: false,
        error: 'rate_limited',
        message: 'تعداد درخواست‌های پیشنهاد سایز بیش از حد مجاز است. چند دقیقه بعد دوباره تلاش کنید.',
      });
      return;
    }

    const productId = String(req.body?.productId || '').trim();
    if (!productId || !/^[a-zA-Z0-9_\-]{1,128}$/.test(productId)) {
      res.status(400).json({
        ok: false,
        error: 'invalid_product_id',
        message: 'شناسه محصول نامعتبر است.',
      });
      return;
    }

    const selectedColor = String(req.body?.color || '').trim().slice(0, 64);
    const fit = req.body?.fit === 'snug' || req.body?.fit === 'loose' ? req.body.fit : 'normal';
    const measurements =
      req.body?.measurements && typeof req.body.measurements === 'object' && !Array.isArray(req.body.measurements)
        ? (req.body.measurements as Record<string, unknown>)
        : {};

    try {
      const prodRes = await firestoreRestGet(`products/${encodeURIComponent(productId)}`);
      if (prodRes.status === 404) {
        res.status(404).json({ ok: false, error: 'product_not_found', message: 'محصول مورد نظر یافت نشد.' });
        return;
      }
      if (prodRes.status === 403) {
        res.status(403).json({ ok: false, error: 'product_unavailable', message: 'این محصول در حال حاضر فعال نیست.' });
        return;
      }
      if (prodRes.status !== 200 || !prodRes.data) {
        console.error(`[size/recommend] product fetch failed: productId=${productId} http=${prodRes.status}`);
        res.status(502).json({ ok: false, error: 'product_read_failed', message: 'خطا در دریافت اطلاعات محصول.' });
        return;
      }

      if (prodRes.data.active !== true || prodRes.data.deleted === true) {
        res.status(404).json({ ok: false, error: 'product_inactive', message: 'این محصول غیرفعال یا آرشیو شده است.' });
        return;
      }

      // Query ONLY active variants (satisfies public firestore.rules without admin credentials)
      const variantsQuery = await firestoreRestQuery(
        'variants',
        [{ field: 'active', op: 'EQUAL', value: true }],
        '',
        200,
        `products/${productId}`
      );
      if (!variantsQuery.ok) {
        console.warn(`[size/recommend] live variants query failed: productId=${productId} http=${variantsQuery.status}`);
      }

      const result = await recommendSizeWithAiAndFallback({
        product: prodRes.data,
        liveVariants: variantsQuery.ok ? variantsQuery.docs : [],
        selectedColor,
        measurements,
        fit,
      });
      res.json(result);
    } catch (err) {
      console.error(`[size/recommend] unexpected error: productId=${productId}`, err instanceof Error ? err.message : 'unknown');
      res.status(500).json({
        ok: false,
        error: 'size_recommend_failed',
        message: 'خطا در محاسبهٔ پیشنهاد سایز. لطفاً دوباره تلاش کنید.',
      });
    }
  });

  // ===========================================================================
  // 3) DISCOUNT CODE VALIDATION ROUTE (Zero listing / zero admin notes)
  // ===========================================================================
  app.post('/api/discounts/validate', async (req, res) => {
    const ip = getClientIp(req);
    const rate = discountCheckLimiter.hit(`disc:${ip}`);
    if (!rate.allowed) {
      res.status(429).json({
        ok: false,
        error: 'rate_limited',
        message: 'تعداد بررسی کد تخفیف بیش از حد مجاز است. چند دقیقه بعد دوباره تلاش کنید.',
      });
      return;
    }

    const code = toAsciiDigits(String(req.body?.code || '')).trim().toUpperCase();
    const subtotal = Number(req.body?.subtotal ?? req.body?.total ?? 0);

    if (!code || !/^[A-Z0-9_\-]{2,40}$/.test(code)) {
      res.status(400).json({ ok: false, error: 'invalid_code', message: 'فرمت کد تخفیف معتبر نیست.' });
      return;
    }
    if (!Number.isFinite(subtotal) || subtotal < 0) {
      res.status(400).json({ ok: false, error: 'invalid_subtotal', message: 'مبلغ سبد خرید معتبر نیست.' });
      return;
    }

    try {
      const { status, data } = await firestoreRestGet(`discountCodes/${encodeURIComponent(code)}`);
      if (status === 404 || !data) {
        res.json({ ok: false, error: 'not_found', message: 'این کد تخفیف معتبر نیست.' });
        return;
      }
      if (status !== 200) {
        res.status(502).json({ ok: false, error: 'lookup_failed', message: 'خطا در بررسی کد تخفیف.' });
        return;
      }

      if (data.active !== true) {
        res.json({ ok: false, error: 'inactive', message: 'این کد تخفیف غیرفعال شده است.' });
        return;
      }

      const nowMs = Date.now();
      if (data.startAt && Date.parse(String(data.startAt)) > nowMs) {
        res.json({ ok: false, error: 'not_started', message: 'زمان اعتبار این کد تخفیف هنوز شروع نشده است.' });
        return;
      }
      if (data.expiresAt && Date.parse(String(data.expiresAt)) < nowMs) {
        res.json({ ok: false, error: 'expired', message: 'مهلت استفاده از این کد تخفیف به پایان رسیده است.' });
        return;
      }

      const usageLimit = Number(data.usageLimit || 0);
      const usageCount = Number(data.usageCount || 0);
      if (usageLimit > 0 && usageCount >= usageLimit) {
        res.json({ ok: false, error: 'usage_limit_reached', message: 'ظرفیت استفاده از این کد تخفیف تکمیل شده است.' });
        return;
      }

      const minTotal = Number(data.minTotal || 0);
      if (minTotal > 0 && subtotal < minTotal) {
        res.json({
          ok: false,
          error: 'below_min_total',
          message: `حداقل مبلغ سفارش برای این کد ${minTotal.toLocaleString('en-US')} تومان است.`,
        });
        return;
      }

      const percent = Math.max(0, Math.min(90, Number(data.percent || 0)));
      if (!percent) {
        res.json({ ok: false, error: 'invalid_percent', message: 'درصد تخفیف این کد معتبر نیست.' });
        return;
      }

      const discountAmount = Math.round((subtotal * percent) / 100);
      res.json({
        ok: true,
        code: String(data.code || code),
        percent,
        minTotal,
        discountAmount,
        message: `${percent}٪ تخفیف با موفقیت اعمال شد.`,
      });
    } catch {
      res.status(502).json({ ok: false, error: 'server_error', message: 'خطا در ارتباط با دیتابیس تخفیف‌ها.' });
    }
  });

  // ===========================================================================
  // 3B) SERVER-AUTHORITATIVE ORDER REQUEST CHECKOUT
  // Validates sizes, stock >= qty, discounts & pricing without decrementing stock
  // yet. Saves order in `awaiting_admin_confirmation` so the store manager must
  // verify physical warehouse stock and approve before card details are sent.
  // ===========================================================================
  const handleGuestOrderRequest = async (req: express.Request, res: express.Response) => {
    const ip = getClientIp(req);
    const rate = guestOrderLimiter.hit(`guest-order:${ip}`);
    if (!rate.allowed) {
      res.status(429).json({
        ok: false,
        error: 'rate_limited',
        retryAfterSec: rate.retryAfterSec,
        message: 'تعداد تلاش‌های ثبت سفارش بیش از حد مجاز است. لطفاً چند دقیقه بعد دوباره تلاش کنید.',
      });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const rawCustomer = (body.customer && typeof body.customer === 'object' ? body.customer : {}) as Record<string, unknown>;
    const customerName = String(rawCustomer.name || '').trim().slice(0, 120);
    const phone = toAsciiDigits(String(rawCustomer.phone || '')).trim().slice(0, 24);
    const address = String(rawCustomer.address || '').trim().slice(0, 600);
    const rawPostal = toAsciiDigits(String(rawCustomer.postal_code ?? rawCustomer.postalCode ?? ''))
      .replace(/[\s\-_]/g, '')
      .trim();

    if (!customerName || !phone || !address) {
      res.status(400).json({
        ok: false,
        error: 'missing_customer_fields',
        message: 'نام و نام خانوادگی، شماره تماس و آدرس کامل الزامی هستند.',
      });
      return;
    }
    if (address.length < 5) {
      res.status(400).json({
        ok: false,
        error: 'invalid_address',
        message: 'لطفاً آدرس کامل و دقیق پستی را وارد کنید.',
      });
      return;
    }
    const cleanPhone10 = phoneLast10(phone);
    if (!cleanPhone10) {
      res.status(400).json({
        ok: false,
        error: 'invalid_phone',
        message: 'شماره تماس باید حداقل ۱۰ رقم معتبر باشد.',
      });
      return;
    }
    if (!rawPostal || !/^\d{10}$/.test(rawPostal)) {
      res.status(400).json({
        ok: false,
        error: 'invalid_postal_code',
        message: 'کد پستی ۱۰ رقمی معتبر (فقط عدد) برای ثبت سفارش الزامی است.',
      });
      return;
    }
    const postalCode = rawPostal;

    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      res.status(400).json({ ok: false, error: 'empty_cart', message: 'سبد خرید خالی است.' });
      return;
    }
    if (rawItems.length > 5) {
      res.status(400).json({
        ok: false,
        error: 'too_many_items',
        message: 'در هر سفارش حداکثر ۵ ردیف کالای متفاوت قابل ثبت است.',
      });
      return;
    }

    const formatMeasInput = (val: unknown): string => {
      if (!val) return '';
      if (typeof val === 'string') return val.trim();
      if (typeof val === 'object' && !Array.isArray(val)) {
        const labels: Record<string, string> = {
          height: 'قد',
          weight: 'وزن',
          waist: 'دور کمر',
          hip: 'دور باسن',
          thigh: 'دور ران',
          calf: 'دور ساق پا',
          leg: 'طول پا',
          pantLength: 'قد شلوار',
          inseam: 'قد داخل پا',
          chest: 'دور سینه',
          bust: 'دور سینه',
          underbust: 'دور زیر سینه',
          arm: 'دور بازو',
          shoulder: 'عرض شانه',
          sleeve: 'طول آستین',
          length: 'قد لباس',
        };
        return Object.entries(val as Record<string, unknown>)
          .filter(([, v]) => v != null && String(v).trim() !== '')
          .map(([k, v]) => `${labels[k] || k} ${toAsciiDigits(String(v)).trim()} ${k === 'weight' ? 'kg' : 'cm'}`)
          .join(' / ');
      }
      return '';
    };
    const hasNumericMeasText = (text: string): boolean => {
      const clean = toAsciiDigits(text).trim();
      return clean.length >= 2 && /\d/.test(clean);
    };

    const ALLOWED_FITS = new Set(['snug', 'normal', 'loose']);
    const normalizedItems: Array<{
      productId: string;
      variantId: string;
      size: string;
      color: string;
      qty: number;
      suggestedSize: string;
      fit: string;
      measurements: string;
    }> = [];
    const orderMeasRaw = formatMeasInput(body.measurements).slice(0, 1000);
    for (const raw of rawItems) {
      const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const productId = String(item.productId || item.product_id || '').trim();
      if (!productId || !/^[a-zA-Z0-9_\-]{1,128}$/.test(productId)) {
        res.status(400).json({ ok: false, error: 'invalid_product_id', message: 'شناسه یکی از محصولات سبد خرید نامعتبر است.' });
        return;
      }
      const qty = Math.floor(Number(item.qty ?? item.quantity ?? 1));
      if (!Number.isFinite(qty) || qty < 1 || qty > 10) {
        res.status(400).json({ ok: false, error: 'invalid_qty', message: 'تعداد هر ردیف کالا باید بین ۱ تا ۱۰ عدد باشد.' });
        return;
      }
      const size = String(item.size || '').trim().slice(0, 32);
      if (!size) {
        res.status(400).json({ ok: false, error: 'size_required', message: 'انتخاب سایز برای تمام اقلام سفارش الزامی است.' });
        return;
      }
      const rawFit = String(item.fit || '').trim();
      normalizedItems.push({
        productId,
        variantId: String(item.variantId || item.variant_id || '').trim().slice(0, 128),
        size,
        color: String(item.color || '').trim().slice(0, 64),
        qty,
        suggestedSize: String(item.suggestedSize || '').trim().slice(0, 32),
        fit: ALLOWED_FITS.has(rawFit) ? rawFit : '',
        measurements: (formatMeasInput(item.measurements) || orderMeasRaw).slice(0, 400),
      });
    }

    const rawClientRef = String(body.clientRef || '').replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 120);
    const orderId = rawClientRef.length >= 12
      ? rawClientRef
      : `ord_${Date.now().toString(36)}_${crypto.randomBytes(8).toString('hex')}`;
    const cleanDiscountCode = toAsciiDigits(String(body.discountCode || '')).trim().toUpperCase().slice(0, 64);
    const cleanShipMethod = body.shippingMethod === 'tipax' ? 'tipax' : 'post';
    let measurements = orderMeasRaw;
    const notes = String(body.notes || '').trim().slice(0, 1000);

    const serverToken = await getServerInternalAdminToken();
    if (!serverToken) {
      res.status(503).json({
        ok: false,
        error: 'firestore_admin_not_ready',
        message: 'اتصال داخلی سرور به پایگاه داده آماده نیست. لطفاً چند لحظه دیگر تلاش کنید.',
      });
      return;
    }

    const lockKey = `guest_order:${orderId}`;
    if (inFlightOrderLocks.has(lockKey)) {
      res.status(409).json({
        ok: false,
        error: 'order_in_progress',
        message: 'این سفارش در حال ثبت است. لطفاً چند ثانیه صبر کنید.',
      });
      return;
    }

    inFlightOrderLocks.add(lockKey);
    try {
      const customerUid = deriveGuestOrderUid(orderId);
      const docName = (relPath: string) => `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/${relPath}`;

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        // 1) Idempotency check on orders/{orderId}
        const existingRes = await firestoreRestGet(`orders/${encodeURIComponent(orderId)}`, serverToken);
        if (existingRes.status === 403) {
          console.error('[orders/guest] Pre-commit orders GET returned 403:', {
            orderId,
            databaseId: DATABASE_ID,
            errorMessage: existingRes.errorMessage || '',
          });
          res.status(503).json({
            ok: false,
            error: 'firestore_admin_permission_denied',
            message: 'دسترسی سرور به پایگاه داده سفارش‌ها با خطا مواجه شد. لطفاً با پشتیبانی تماس بگیرید.',
          });
          return;
        }
        if (existingRes.status === 200 && existingRes.data) {
          const ex = existingRes.data;
          if (phoneLast10(String(ex.phone || '')) === cleanPhone10) {
            const linkRes = await createOrderTelegramDeepLink(workflowDeps, {
              orderId,
              orderCode: String(ex.orderCode || ''),
              customerUid: String(ex.customerUid || customerUid),
              bearerToken: serverToken,
            }).catch(() => ({ ok: false as const }));
            res.json({
              ok: true,
              duplicate: true,
              orderId,
              orderCode: String(ex.orderCode || ''),
              subtotal: Number(ex.subtotal || 0),
              discountAmount: Number(ex.discountAmount || 0),
              shippingCost: Number(ex.shippingCost || 0),
              total: Number(ex.total || 0),
              paymentStatus: String(ex.paymentStatus || 'unpaid'),
              status: String(ex.status || 'awaiting_admin_confirmation'),
              reservationMinutes: Number(ex.reservationMinutes || 60),
              reservationExpiresAt: ex.reservationExpiresAt ? String(ex.reservationExpiresAt) : null,
              guestOrderToken: signGuestOrderToken(orderId),
              deepLink: linkRes.ok ? linkRes.deepLink || null : null,
              botUsername: linkRes.ok ? linkRes.botUsername || null : null,
            });
            return;
          }
          res.status(409).json({
            ok: false,
            error: 'duplicate_client_ref',
            message: 'شناسه سفارش تکراری است. لطفاً صفحه را تازه‌سازی و دوباره تلاش کنید.',
          });
          return;
        }

        // 2) Read authoritative storeSettings
        const settingsRes = await firestoreRestGet('storeSettings/main', serverToken);
        const settings = settingsRes.status === 200 && settingsRes.data ? settingsRes.data : {};
        const reservationMinutes = Math.max(15, Math.min(1440, Math.floor(Number(settings.reservationMinutes || 60))));

        // 3) Read every unique product doc (with updateTime for atomic embedded stock sync)
        const uniqueProductIds = [...new Set(normalizedItems.map((it) => it.productId))];
        const productMap = new Map<string, { data: Record<string, unknown>; updateTime?: string }>();
        for (const pid of uniqueProductIds) {
          const pRes = await firestoreRestGetWithMeta(`products/${encodeURIComponent(pid)}`, serverToken);
          if (pRes.status !== 200 || !pRes.data) {
            res.status(400).json({ ok: false, error: 'product_not_found', message: 'یکی از محصولات سبد خرید دیگر در فروشگاه موجود نیست.' });
            return;
          }
          if (pRes.data.active !== true || pRes.data.deleted === true) {
            res.status(400).json({
              ok: false,
              error: 'product_inactive',
              message: `محصول «${String(pRes.data.name || pid)}» در حال حاضر غیرفعال یا ناموجود است.`,
            });
            return;
          }
          productMap.set(pid, { data: pRes.data, updateTime: pRes.updateTime });
        }

        // 4) Resolve & aggregate variants (strict size validation — never fall back to DEFAULT on sized products)
        type ResolvedGuestEntry = {
          productId: string;
          variantId: string;
          requestedSize: string;
          productHasSizes: boolean;
          qty: number;
          suggestedSize: string;
          fit: string;
          measurements: string;
          prod: Record<string, unknown>;
        };
        const resolvedEntries: ResolvedGuestEntry[] = [];
        const seenVariantKeys = new Map<string, ResolvedGuestEntry>();

        for (const it of normalizedItems) {
          const prod = productMap.get(it.productId)!.data;
          const embedded = Array.isArray(prod.variants) ? (prod.variants as Array<Record<string, unknown>>) : [];
          const prodSizes = Array.isArray(prod.sizes) ? prod.sizes.map((s) => String(s || '').trim()).filter(Boolean) : [];
          const productHasSizes =
            prodSizes.length > 0 ||
            embedded.some((v) => {
              const s = String(v.size || '').trim();
              return s !== '' && s !== 'تک‌سایز';
            });

          if (productHasSizes && (!it.size || it.size === 'تک‌سایز')) {
            res.status(400).json({
              ok: false,
              error: 'size_required',
              message: `انتخاب سایز معتبر برای «${String(prod.name || it.productId)}» الزامی است.`,
            });
            return;
          }

          const hasSizeChartObj = Boolean(
            prod.sizeChart &&
              typeof prod.sizeChart === 'object' &&
              Array.isArray((prod.sizeChart as Record<string, unknown>).rows) &&
              ((prod.sizeChart as Record<string, unknown>).rows as unknown[]).length > 0
          );
          const effectiveItemMeas = it.measurements || measurements.slice(0, 400);
          if ((productHasSizes || hasSizeChartObj) && !hasNumericMeasText(effectiveItemMeas)) {
            res.status(400).json({
              ok: false,
              error: 'measurements_required',
              message: `تکمیل بخش پیشنهاد سایز و ثبت اندازه‌های عددی (مانند طول پا، دور کمر و ...) برای «${String(prod.name || it.productId)}» الزامی است.`,
            });
            return;
          }

          let resolvedVariantId = it.variantId;
          if (!resolvedVariantId) {
            if (embedded.length > 0) {
              const match =
                embedded.find((v) => String(v.size || '').trim() === it.size && String(v.color || '').trim() === it.color) ||
                (!it.color ? embedded.find((v) => String(v.size || '').trim() === it.size) : undefined);
              if (!match?.variantId) {
                res.status(400).json({
                  ok: false,
                  error: 'variant_not_found',
                  message: `سایز یا رنگ انتخاب‌شده برای «${String(prod.name || it.productId)}» معتبر نیست.`,
                });
                return;
              }
              resolvedVariantId = String(match.variantId);
            } else if (!productHasSizes) {
              resolvedVariantId = 'DEFAULT';
            } else {
              res.status(400).json({
                ok: false,
                error: 'variant_not_found',
                message: `موجودی سایز انتخاب‌شده برای «${String(prod.name || it.productId)}» ثبت نشده است.`,
              });
              return;
            }
          }
          if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(resolvedVariantId)) {
            res.status(400).json({ ok: false, error: 'invalid_variant_id', message: 'شناسه تنوع محصول نامعتبر است.' });
            return;
          }

          const vKey = `${it.productId}::${resolvedVariantId}`;
          const existingEntry = seenVariantKeys.get(vKey);
          if (existingEntry) {
            existingEntry.qty += it.qty;
            if (!existingEntry.suggestedSize && it.suggestedSize) existingEntry.suggestedSize = it.suggestedSize;
            if (!existingEntry.fit && it.fit) existingEntry.fit = it.fit;
            if (!existingEntry.measurements && effectiveItemMeas) existingEntry.measurements = effectiveItemMeas;
            if (existingEntry.qty > 10) {
              res.status(400).json({ ok: false, error: 'qty_exceeded', message: 'حداکثر تعداد مجاز از هر تنوع ۱۰ عدد است.' });
              return;
            }
          } else {
            const entry: ResolvedGuestEntry = {
              productId: it.productId,
              variantId: resolvedVariantId,
              requestedSize: it.size,
              productHasSizes,
              qty: it.qty,
              suggestedSize: it.suggestedSize,
              fit: it.fit,
              measurements: effectiveItemMeas,
              prod,
            };
            seenVariantKeys.set(vKey, entry);
            resolvedEntries.push(entry);
          }
        }

        if (!measurements) {
          measurements = resolvedEntries
            .map((e) => {
              if (!e.measurements) return '';
              return resolvedEntries.length > 1
                ? `${String(e.prod.name || e.productId)} (${e.requestedSize}): ${e.measurements}`
                : e.measurements;
            })
            .filter(Boolean)
            .join(' | ')
            .slice(0, 1000);
        }

        // 5) Read every variant doc with updateTime for strict optimistic locking
        const variantDocs: Array<{
          entry: ResolvedGuestEntry;
          vData: Record<string, unknown>;
          updateTime?: string;
          available: number;
        }> = [];
        for (const entry of resolvedEntries) {
          const vRes = await firestoreRestGetWithMeta(
            `products/${encodeURIComponent(entry.productId)}/variants/${encodeURIComponent(entry.variantId)}`,
            serverToken
          );
          if (vRes.status !== 200 || !vRes.data) {
            res.status(400).json({
              ok: false,
              error: 'variant_not_found',
              message: `موجودی تنوع انتخاب‌شده برای «${String(entry.prod.name || entry.productId)}» در سیستم ثبت نشده است.`,
            });
            return;
          }
          if (vRes.data.active !== true) {
            res.status(400).json({
              ok: false,
              error: 'variant_inactive',
              message: `تنوع انتخاب‌شده برای «${String(entry.prod.name || entry.productId)}» غیرفعال شده است.`,
            });
            return;
          }
          if (entry.productHasSizes && String(vRes.data.size || '').trim() !== entry.requestedSize) {
            res.status(400).json({
              ok: false,
              error: 'size_mismatch',
              message: `سایز انتخاب‌شده برای «${String(entry.prod.name || entry.productId)}» با موجودی ثبت‌شده همخوانی ندارد.`,
            });
            return;
          }
          const available = Math.floor(Number(vRes.data.stock ?? 0));
          if (available < entry.qty) {
            const label = [vRes.data.size, vRes.data.color].filter(Boolean).join(' / ');
            res.status(409).json({
              ok: false,
              error: 'insufficient_stock',
              message:
                available <= 0
                  ? `موجودی «${String(entry.prod.name || '')}» (${label}) به اتمام رسیده است.`
                  : `موجودی «${String(entry.prod.name || '')}» (${label}) فقط ${available} عدد است.`,
            });
            return;
          }
          variantDocs.push({ entry, vData: vRes.data, updateTime: vRes.updateTime, available });
        }

        // 6) Optional discount code read & validation
        let discountMeta: { data: Record<string, unknown>; updateTime?: string } | null = null;
        if (cleanDiscountCode) {
          if (!/^[A-Z0-9_\-]{1,64}$/.test(cleanDiscountCode)) {
            res.status(400).json({ ok: false, error: 'invalid_discount', message: 'کد تخفیف واردشده معتبر نیست.' });
            return;
          }
          const dRes = await firestoreRestGetWithMeta(`discountCodes/${encodeURIComponent(cleanDiscountCode)}`, serverToken);
          if (dRes.status !== 200 || !dRes.data) {
            res.status(400).json({ ok: false, error: 'discount_not_found', message: 'کد تخفیف واردشده معتبر نیست.' });
            return;
          }
          discountMeta = { data: dRes.data, updateTime: dRes.updateTime };
        }

        // 7) Authoritative server-side pricing, discount & shipping calculation
        let subtotal = 0;
        const itemIds: string[] = [];
        const preparedItems: Array<{
          itemId: string;
          productId: string;
          variantId: string;
          itemDoc: Record<string, unknown>;
          trackerItem: Record<string, unknown>;
        }> = [];

        for (let idx = 0; idx < variantDocs.length; idx += 1) {
          const { entry, vData } = variantDocs[idx];
          const basePrice = Math.max(0, Number(entry.prod.price || 0));
          const salePrice = Number(entry.prod.salePrice || 0);
          const unitPrice = Number.isFinite(salePrice) && salePrice > 0 && salePrice < basePrice ? salePrice : basePrice;
          if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
            res.status(409).json({
              ok: false,
              error: 'invalid_product_price',
              message: `قیمت محصول «${String(entry.prod.name || entry.productId)}» نامعتبر است و فعلاً قابل سفارش نیست.`,
            });
            return;
          }
          const lineTotal = unitPrice * entry.qty;
          subtotal += lineTotal;

          const itemId = `${orderId}_i${idx + 1}`;
          itemIds.push(itemId);

          const images = Array.isArray(entry.prod.images) ? entry.prod.images : [];
          const imageUrl = typeof images[0] === 'string' ? images[0].slice(0, 500) : '';

          preparedItems.push({
            itemId,
            productId: entry.productId,
            variantId: entry.variantId,
            itemDoc: {
              orderId,
              customerUid,
              productId: entry.productId,
              variantId: entry.variantId,
              variantSku: String(vData.sku || entry.prod.code || '').slice(0, 96),
              productName: String(entry.prod.name || '').slice(0, 160),
              productCode: String(entry.prod.code || '').slice(0, 64),
              imageUrl,
              size: String(vData.size || 'تک‌سایز').slice(0, 32),
              color: String(vData.color || '').slice(0, 64),
              ...(entry.suggestedSize ? { suggestedSize: entry.suggestedSize } : {}),
              ...(entry.fit ? { fit: entry.fit } : {}),
              ...(entry.measurements ? { measurements: entry.measurements } : {}),
              quantity: entry.qty,
              price: unitPrice,
              lineTotal,
            },
            trackerItem: {
              productName: String(entry.prod.name || '').slice(0, 160),
              productCode: String(entry.prod.code || '').slice(0, 64),
              size: String(vData.size || 'تک‌سایز').slice(0, 32),
              color: String(vData.color || '').slice(0, 64),
              quantity: entry.qty,
            },
          });
        }

        let appliedDiscountCode = '';
        let discountAmount = 0;
        if (discountMeta) {
          const d = discountMeta.data;
          const nowMs = Date.now();
          if (d.active !== true) {
            res.status(400).json({ ok: false, error: 'discount_inactive', message: 'این کد تخفیف غیرفعال شده است.' });
            return;
          }
          const startMs = d.startAt ? Date.parse(String(d.startAt)) : NaN;
          if (Number.isFinite(startMs) && startMs > nowMs) {
            res.status(400).json({ ok: false, error: 'discount_not_started', message: 'زمان اعتبار این کد تخفیف هنوز شروع نشده است.' });
            return;
          }
          const expMs = d.expiresAt ? Date.parse(String(d.expiresAt)) : NaN;
          if (Number.isFinite(expMs) && expMs < nowMs) {
            res.status(400).json({ ok: false, error: 'discount_expired', message: 'مهلت استفاده از این کد تخفیف به پایان رسیده است.' });
            return;
          }
          const usageLimit = Number(d.usageLimit || 0);
          const usageCount = Number(d.usageCount || 0);
          if (usageLimit > 0 && usageCount >= usageLimit) {
            res.status(400).json({ ok: false, error: 'discount_exhausted', message: 'ظرفیت استفاده از این کد تخفیف تکمیل شده است.' });
            return;
          }
          const minTotal = Number(d.minTotal || 0);
          if (minTotal > 0 && subtotal < minTotal) {
            res.status(400).json({
              ok: false,
              error: 'discount_min_total',
              message: `حداقل مبلغ سفارش برای این کد ${minTotal.toLocaleString('en-US')} تومان است.`,
            });
            return;
          }
          const percent = Math.max(0, Math.min(90, Number(d.percent || 0)));
          discountAmount = Math.round((subtotal * percent) / 100);
          appliedDiscountCode = cleanDiscountCode;
        }

        const baseShip = cleanShipMethod === 'tipax' ? Number(settings.tipaxCost || 0) : Number(settings.postCost || 0);
        const freeThreshold = Number(settings.freeShippingThreshold || 0);
        const shippingCost = freeThreshold > 0 && subtotal >= freeThreshold ? 0 : baseShip;
        const total = Math.max(0, subtotal - discountAmount) + shippingCost;

        const itemsSummary = preparedItems
          .map(({ itemDoc }) => {
            const meta = [itemDoc.size, itemDoc.color].filter(Boolean).join(' / ');
            return `${String(itemDoc.productName)} (${meta}) × ${Number(itemDoc.quantity)}`;
          })
          .join(' | ')
          .slice(0, 1000);

        const dNow = new Date();
        const yy = String(dNow.getFullYear()).slice(-2);
        const mm = String(dNow.getMonth() + 1).padStart(2, '0');
        const dd = String(dNow.getDate()).padStart(2, '0');
        const rand4 = crypto.randomInt(1000, 10000);
        const orderCode = `NV-${yy}${mm}${dd}-${rand4}`;
        const trackKey = computeTrackKey(orderCode, phone);
        const reservationExpiresDate = new Date(Date.now() + reservationMinutes * 60 * 1000);

        // 8) Build single atomic Firestore REST :commit for order request (stock is NOT decremented until admin confirms)
        const writes: Array<Record<string, unknown>> = [];

        for (const p of preparedItems) {
          writes.push({
            update: {
              name: docName(`orderItems/${p.itemId}`),
              fields: encodeFsFields(p.itemDoc),
            },
            updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
            currentDocument: { exists: false },
          });
        }

        const createdOrderFields: Record<string, unknown> = {
          orderCode,
          clientRef: orderId,
          customerUid,
          trackKey,
          itemIds,
          customerName,
          phone,
          address,
          postalCode,
          status: 'awaiting_admin_confirmation',
          paymentStatus: 'unpaid',
          paymentProvider: '',
          paymentRef: '',
          shippingMethod: cleanShipMethod,
          shippingCost,
          carrier: '',
          trackingCode: '',
          subtotal,
          discountCode: appliedDiscountCode,
          discountAmount,
          total,
          itemsSummary,
          measurements,
          notes,
          stockReserved: false,
          stockReleased: false,
          reservationMinutes,
          reservationExpiresAt: fsTimestamp(reservationExpiresDate),
          statusHistory: [
            {
              at: new Date().toISOString(),
              by: 'customer',
              type: 'order_requested',
              from: '',
              to: 'awaiting_admin_confirmation',
              note: 'درخواست سفارش با سایز انتخابی ثبت شد (در انتظار بررسی موجودی و تأیید مدیر)',
            },
          ],
        };

        writes.push({
          update: {
            name: docName(`orders/${orderId}`),
            fields: encodeFsFields(createdOrderFields),
          },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
          currentDocument: { exists: false },
        });

        writes.push({
          update: {
            name: docName(`orderTrackers/${trackKey}`),
            fields: encodeFsFields({
              trackKey,
              orderId,
              orderCode,
              status: 'awaiting_admin_confirmation',
              paymentStatus: 'unpaid',
              itemsSummary,
              items: preparedItems.map((p) => p.trackerItem),
              shippingMethod: cleanShipMethod,
              shippingCost,
              carrier: '',
              trackingCode: '',
              subtotal,
              discountAmount,
              total,
              reservationExpiresAt: fsTimestamp(reservationExpiresDate),
              stockReleased: false,
            }),
          },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
          currentDocument: { exists: false },
        });

        const commitRes = await firestoreRestCommit(writes, serverToken);
        if (commitRes.ok) {
          const [notifyRes, linkRes] = await Promise.all([
            dispatchAdminOrderNotification(workflowDeps, {
              orderId,
              order: {
                ...createdOrderFields,
                createdAt: new Date().toISOString(),
              },
              bearerToken: serverToken,
            }).catch(() => ({ ok: false as const })),
            createOrderTelegramDeepLink(workflowDeps, {
              orderId,
              orderCode,
              customerUid,
              bearerToken: serverToken,
            }).catch(() => ({ ok: false as const })),
          ]);

          res.status(201).json({
            ok: true,
            duplicate: false,
            orderId,
            orderCode,
            subtotal,
            discountAmount,
            shippingCost,
            total,
            paymentStatus: 'unpaid',
            status: 'awaiting_admin_confirmation',
            reservationMinutes,
            reservationExpiresAt: reservationExpiresDate.toISOString(),
            guestOrderToken: signGuestOrderToken(orderId),
            telegramAdminNotified: Boolean(notifyRes.ok),
            deepLink: linkRes.ok ? linkRes.deepLink || null : null,
            botUsername: linkRes.ok ? linkRes.botUsername || null : null,
          });
          return;
        }

        if (commitRes.conflict && attempt < 3) {
          continue;
        }

        console.error('[orders/guest] Firestore commit failed:', {
          status: commitRes.status,
          conflict: Boolean(commitRes.conflict),
          error: commitRes.error || 'unknown',
          existingOrderGetStatus: existingRes.status,
          orderId,
          databaseId: DATABASE_ID,
        });

        res.status(commitRes.conflict ? 409 : 502).json({
          ok: false,
          error: commitRes.conflict ? 'concurrent_stock_conflict' : 'order_commit_failed',
          message: commitRes.conflict
            ? 'اطلاعات سفارش هم‌زمان تغییر کرده است. لطفاً یک بار دیگر تلاش کنید.'
            : 'خطا در ثبت درخواست سفارش. لطفاً دوباره تلاش کنید.',
        });
        return;
      }
    } finally {
      inFlightOrderLocks.delete(lockKey);
    }
  };

  app.post('/api/orders/guest', requireCsrfProtection, handleGuestOrderRequest);
  app.post('/api/orders/request', requireCsrfProtection, handleGuestOrderRequest);

  // ===========================================================================
  // 4) ORDER TRACKING ROUTE (Zero PII, Rate-Limited, No orders listing)
  // ===========================================================================
  app.post('/api/orders/track', async (req, res) => {
    const ip = getClientIp(req);
    const reqCheck = trackReqLimiter.hit(`track-req:${ip}`);
    if (!reqCheck.allowed) {
      res.status(429).json({
        ok: false,
        found: false,
        error: 'rate_limited',
        retryAfterSec: reqCheck.retryAfterSec,
        message: 'تعداد درخواست‌های پیگیری بیش از حد مجاز است. لطفاً چند دقیقه بعد تلاش کنید.',
      });
      return;
    }

    const failCheck = trackFailLimiter.check(`track-fail:${ip}`);
    if (!failCheck.allowed) {
      res.status(429).json({
        ok: false,
        found: false,
        error: 'too_many_failed_attempts',
        retryAfterSec: failCheck.retryAfterSec,
        message: 'تعداد تلاش‌های ناموفق پیگیری به حد مجاز رسیده است. لطفاً ۱۰ دقیقه بعد تلاش کنید.',
      });
      return;
    }

    const rawCode = toAsciiDigits(String(req.body?.code || '')).trim().toUpperCase();
    const rawPhone = String(req.body?.phone || '').trim();
    const trackKey = computeTrackKey(rawCode, rawPhone);

    if (!rawCode || !trackKey) {
      trackFailLimiter.hit(`track-fail:${ip}`);
      res.status(400).json({
        ok: false,
        found: false,
        error: 'invalid_input',
        message: 'کد سفارش و شماره تماس معتبر (حداقل ۱۰ رقم) را وارد کنید.',
      });
      return;
    }

    try {
      const { status, data } = await firestoreRestGet(`orderTrackers/${trackKey}`);
      if (status === 404 || !data) {
        trackFailLimiter.hit(`track-fail:${ip}`);
        res.json({
          ok: true,
          found: false,
          message: 'سفارشی با این کد و شماره تماس پیدا نشد.',
        });
        return;
      }
      if (status !== 200) {
        res.status(502).json({
          ok: false,
          found: false,
          error: 'lookup_failed',
          message: 'خطا در استعلام وضعیت سفارش.',
        });
        return;
      }

      const trackStatus = normalizeOrderStatus(String(data.status || 'awaiting_admin_confirmation'));
      const trackPayStatus = String(data.paymentStatus || 'unpaid');
      const canUseTelegram =
        !isCancelledOrRejectedStatus(trackStatus) &&
        trackPayStatus !== 'paid' &&
        !['delivered', 'handed_to_carrier', 'in_transit'].includes(trackStatus) &&
        Boolean(data.orderId);

      let telegramDeepLink = '';
      let telegramBotUsername = '';
      let telegramLinked = false;
      let paymentInstructions: { card_number: string; card_holder: string; bank_name: string } | null = null;
      const canShowPaymentInstructions = allowsBankCardDispatch(trackStatus, trackPayStatus);

      if (canUseTelegram || canShowPaymentInstructions) {
        const serverToken = await getServerInternalAdminToken().catch(() => '');
        if (serverToken) {
          const [ordCheck, bankRes] = await Promise.all([
            data.orderId
              ? firestoreRestGet(`orders/${encodeURIComponent(String(data.orderId))}`, serverToken).catch(() => null)
              : Promise.resolve(null),
            canShowPaymentInstructions ? getBankPaymentSettings(serverToken).catch(() => null) : Promise.resolve(null),
          ]);
          if (ordCheck?.status === 200 && ordCheck.data) {
            telegramLinked = Boolean(String(ordCheck.data.telegramChatId || '').trim());
          }
          if (bankRes?.complete && bankRes.cardNumber) {
            paymentInstructions = {
              card_number: bankRes.cardNumber,
              card_holder: bankRes.cardHolder,
              bank_name: bankRes.bankName,
            };
          }
          if (canUseTelegram && !telegramLinked && getTelegramConfig().token) {
            const linkRes = await createOrderTelegramDeepLink(workflowDeps, {
              orderId: String(data.orderId),
              orderCode: String(data.orderCode || rawCode),
              customerUid: '',
              bearerToken: serverToken,
            }).catch(() => null);
            if (linkRes?.ok && linkRes.deepLink) {
              telegramDeepLink = linkRes.deepLink;
              telegramBotUsername = linkRes.botUsername || '';
            }
          }
        }
      }

      // Return strictly non-PII tracking projection (ZERO address, ZERO postalCode, ZERO phone!)
      res.json({
        ok: true,
        found: true,
        order: {
          order_code: data.orderCode || rawCode,
          created_date: data.createdAt || null,
          items_summary: data.itemsSummary || '',
          items: Array.isArray(data.items) ? data.items : [],
          status: data.status || 'awaiting_admin_confirmation',
          payment_status: data.paymentStatus || 'unpaid',
          reject_reason: data.rejectReason || '',
          shipping_method: data.shippingMethod || 'post',
          shipping_cost: Number(data.shippingCost || 0),
          carrier: data.carrier || '',
          tracking_code: data.trackingCode || '',
          handed_to_carrier_at: data.handedToCarrierAt || null,
          subtotal: Number(data.subtotal || 0),
          discount_amount: Number(data.discountAmount || 0),
          total: Number(data.total || 0),
          reservation_expires_at: data.reservationExpiresAt || null,
          stock_released: Boolean(data.stockReleased),
          telegram_linked: telegramLinked,
          ...(paymentInstructions ? { payment_instructions: paymentInstructions } : {}),
          ...(telegramDeepLink ? { telegram_deep_link: telegramDeepLink, telegram_bot_username: telegramBotUsername } : {}),
        },
      });
    } catch {
      res.status(502).json({
        ok: false,
        found: false,
        error: 'server_error',
        message: 'خطا در ارتباط با سرور پیگیری سفارش.',
      });
    }
  });

  // ===========================================================================
  // 5) ORDER ENDPOINT GUARD (Transparent Starter Tier Transaction Info)
  // ===========================================================================
  app.post('/api/orders', requireCustomerOrAdmin, (_req, res) => {
    res.status(409).json({
      ok: false,
      error: 'use_firestore_atomic_transaction',
      message:
        'در پلن Starter Tier، ثبت اتمیک سفارش از طریق تراکنش Firestore کلاینت (همراه با اعتبارسنجی Rules) انجام می‌شود.',
    });
  });

  // ===========================================================================
  // 6) TELEGRAM BOT NOTIFICATION ROUTES (Phase 5 — Preserves existing NOVA SPORT bot)
  // ===========================================================================
  app.get('/api/telegram/status', requireAdminSession, (_req, res) => {
    const tg = getTelegramConfig();
    res.json({
      ok: true,
      configured: tg.configured,
      hasToken: tg.hasToken,
      hasChatId: tg.hasChatId,
    });
  });

  app.get('/api/telegram/health', requireAdminSession, async (_req, res) => {
    const tg = getTelegramConfig();
    if (!tg.configured) {
      res.json({
        ok: false,
        configured: false,
        error: 'telegram_secrets_missing',
        message: 'متغیرهای TELEGRAM_BOT_TOKEN یا TELEGRAM_CHAT_ID روی سرور تنظیم نشده‌اند.',
      });
      return;
    }
    try {
      const [meRes, chatRes] = await Promise.all([
        fetch(`https://api.telegram.org/bot${tg.token}/getMe`, { signal: AbortSignal.timeout(10000) }),
        fetch(
          `https://api.telegram.org/bot${tg.token}/getChat?chat_id=${encodeURIComponent(tg.chatId)}`,
          { signal: AbortSignal.timeout(10000) }
        ),
      ]);
      const meData = (await meRes.json().catch(() => ({}))) as {
        ok?: boolean;
        description?: string;
        result?: { username?: string; first_name?: string };
      };
      const chatData = (await chatRes.json().catch(() => ({}))) as {
        ok?: boolean;
        description?: string;
        result?: { type?: string };
      };
      const ok = Boolean(meRes.ok && meData.ok && chatRes.ok && chatData.ok);
      res.json({
        ok,
        configured: true,
        botOk: Boolean(meRes.ok && meData.ok),
        botUsername: meData.result?.username || null,
        botName: meData.result?.first_name || null,
        chatOk: Boolean(chatRes.ok && chatData.ok),
        chatType: chatData.result?.type || null,
        error: ok ? null : meData.description || chatData.description || 'telegram_health_check_failed',
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        configured: true,
        error: err instanceof Error ? err.message : 'telegram_network_error',
      });
    }
  });

  app.post('/api/telegram/test', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const tg = getTelegramConfig();
    if (!tg.configured) {
      res.json({
        ok: false,
        error: 'telegram_secrets_missing',
        message: 'متغیرهای TELEGRAM_BOT_TOKEN یا TELEGRAM_CHAT_ID در Secrets سرور تنظیم نشده‌اند.',
      });
      return;
    }

    const eventId = `test-${Date.now()}`;
    const { caption, extra, imageUrls } = buildCaption({ type: 'test' });
    const sent = await sendTelegram({
      token: tg.token,
      chatId: tg.chatId,
      caption,
      extra,
      imageUrls,
    });

    if (req.adminSession) {
      const adminToken = await getValidAdminFirebaseToken(req.adminSession);
      if (adminToken) {
        await createTelegramLogIdempotent(
          eventId,
          sent.ok ? 'test' : `error:${String(sent.error || 'failed').slice(0, 180)}`,
          adminToken,
          undefined,
          sent.ok && sent.messageId ? `sent:${sent.messageId}` : 'failed'
        );
      }
    }

    if (!sent.ok) {
      res.json({
        ok: false,
        error: sent.error || 'telegram_send_failed',
        message: 'ارسال پیام به تلگرام توسط Telegram API رد شد یا با خطا مواجه شد.',
      });
      return;
    }
    res.json({
      ok: true,
      method: sent.method,
      message_id: sent.messageId ?? null,
      message_ids: sent.messageIds ?? [],
      notes: sent.notes || '',
    });
  });

  // Admin-only: send a realistic, clearly labeled TEST order notification to Telegram (zero Firestore writes!)
  app.post('/api/telegram/test-order', requireCsrfProtection, requireAdminSession, async (_req: AuthedRequest, res) => {
    const tg = getTelegramConfig();
    if (!tg.configured) {
      res.json({
        ok: false,
        error: 'telegram_secrets_missing',
        message: 'متغیرهای TELEGRAM_BOT_TOKEN یا TELEGRAM_CHAT_ID در Secrets سرور تنظیم نشده‌اند.',
      });
      return;
    }

    const sampleOrderCode = `NS-TEST-${String(Date.now()).slice(-4)}`;
    const { caption, extra, imageUrls } = buildCaption({
      type: 'order',
      orderCode: sampleOrderCode,
      orderId: 'TEST_ONLY_NOT_SAVED',
      orderStatus: 'awaiting_admin_confirmation',
      paymentStatus: 'unpaid',
      shippingMethod: 'post',
      shippingCost: 0,
      subtotal: 1250000,
      discountAmount: 0,
      total: 1250000,
      customer: {
        name: 'مشتری آزمایشی (تست)',
        phone: '09150000000',
        address: 'مشهد — آدرس آزمایشی جهت بررسی فرمت اعلان تلگرام',
        postal_code: '9188800000',
      },
      items: [
        {
          name: 'تیشرت ورزشی نوا اسپرت (آزمایشی)',
          code: 'NOVA_TEST_01',
          size: 'L',
          color: 'آبی',
          fit: 'normal',
          qty: 1,
          price: 1250000,
        },
      ],
      createdAt: new Date().toISOString(),
    });

    const testBanner =
      '🧪 <b>[تست سفارش آزمایشی — ثبت‌نشده در دیتابیس]</b>\n' +
      '<i>این پیام صرفاً برای تست ظاهر اعلان سفارش جدید ارسال شده و هیچ موجودی یا سفارشی در سایت تغییر نکرده است.</i>\n\n';

    const sent = await sendTelegram({
      token: tg.token,
      chatId: tg.chatId,
      caption: `${testBanner}${caption}`,
      extra,
      imageUrls,
    });

    if (!sent.ok) {
      res.json({
        ok: false,
        error: sent.error || 'telegram_send_failed',
        message: 'ارسال سفارش آزمایشی به تلگرام ناموفق بود.',
      });
      return;
    }

    res.json({
      ok: true,
      orderCode: sampleOrderCode,
      method: sent.method,
      message_id: sent.messageId ?? null,
      message_ids: sent.messageIds ?? [],
      notes: sent.notes || '',
    });
  });

  // Notification 1: Size Request (Server fetches real active product from Firestore — no forged text!)
  app.post('/api/telegram/size-request', async (req, res) => {
    const ip = getClientIp(req);
    const rate = sizeNotifyLimiter.hit(`size:${ip}`);
    if (!rate.allowed) {
      res.status(429).json({ ok: false, error: 'rate_limited', message: 'تعداد درخواست‌ها بیش از حد مجاز است.' });
      return;
    }

    const body = req.body || {};
    if (body.consent !== true) {
      res.status(400).json({ ok: false, error: 'consent_required', message: 'رضایت مشتری برای ارسال اندازه‌ها الزامی است.' });
      return;
    }

    const productId = String(body.productId || '').trim();
    const eventId = String(body.eventId || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(productId)) {
      res.status(400).json({ ok: false, error: 'invalid_product_id' });
      return;
    }
    if (!/^[a-zA-Z0-9_\-]{8,128}$/.test(eventId)) {
      res.status(400).json({ ok: false, error: 'invalid_event_id' });
      return;
    }

    const tg = getTelegramConfig();
    if (!tg.configured) {
      res.json({ ok: false, error: 'telegram_secrets_missing' });
      return;
    }

    const dedupKey = `size:${eventId}`;
    if (isRecentEvent(dedupKey) || inFlightTelegramEvents.has(dedupKey)) {
      res.json({ ok: true, duplicate: true });
      return;
    }

    // Read authoritative product directly from Firestore (reject non-existent/inactive products!)
    const { status, data: prod } = await firestoreRestGet(`products/${encodeURIComponent(productId)}`);
    if (status !== 200 || !prod || prod.active !== true || prod.deleted === true) {
      res.status(404).json({ ok: false, error: 'product_not_found' });
      return;
    }

    const rawMeas = (body.measurements && typeof body.measurements === 'object' ? body.measurements : {}) as Record<
      string,
      unknown
    >;
    const cleanMeas: Record<string, number> = {};
    const allowedMeasKeys = [
      'height', 'weight', 'waist', 'hip', 'thigh', 'calf', 'pantLength', 'inseam', 'leg',
      'chest', 'bust', 'underbust', 'arm', 'shoulder', 'sleeve', 'length',
    ];
    for (const k of allowedMeasKeys) {
      const n = Number(rawMeas[k]);
      if (Number.isFinite(n) && n > 10 && n < 300) {
        cleanMeas[k] = n;
      }
    }
    if (Object.keys(cleanMeas).length === 0) {
      res.status(400).json({ ok: false, error: 'invalid_measurements' });
      return;
    }

    const images = Array.isArray(prod.images) ? prod.images.map(String) : [];
    const salePrice = Number(prod.salePrice || 0);
    const regularPrice = Number(prod.price || 0);
    const effectivePrice = salePrice > 0 && salePrice < regularPrice ? salePrice : regularPrice;
    const origin = getSeoBaseUrl(req);

    const { caption, extra, imageUrls } = buildCaption({
      type: 'size_request',
      product: {
        id: productId,
        name: String(prod.name || ''),
        code: String(prod.code || ''),
        price: effectivePrice,
        url: `${origin}/product/${productId}`,
        imageUrl: images[0] || '',
      },
      measurements: cleanMeas,
      fit: ['snug', 'normal', 'loose'].includes(String(body.fit)) ? String(body.fit) : 'normal',
      suggestedSize: body.suggestedSize ? String(body.suggestedSize).slice(0, 32) : null,
      chosenSize: body.chosenSize ? String(body.chosenSize).slice(0, 32) : null,
      reason: body.reason ? String(body.reason).slice(0, 300) : undefined,
      requestId: eventId,
    });

    inFlightTelegramEvents.add(dedupKey);
    try {
      const sent = await sendTelegram({
        token: tg.token,
        chatId: tg.chatId,
        caption,
        extra,
        imageUrls,
      });

      if (!sent.ok) {
        res.json({ ok: false, error: sent.error || 'telegram_send_failed' });
        return;
      }
      markEventSent(dedupKey);
      res.json({
        ok: true,
        method: sent.method,
        message_id: sent.messageId ?? null,
        message_ids: sent.messageIds ?? [],
        notes: sent.notes || '',
      });
    } finally {
      inFlightTelegramEvents.delete(dedupKey);
    }
  });

  // Notification 2: New Order (Verified directly from Firestore)
  app.post('/api/telegram/order-created', requireCustomerOrAdmin, async (req: AuthedRequest, res) => {
    const orderId = String(req.body?.orderId || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, error: 'invalid_order_id' });
      return;
    }

    const tg = getTelegramConfig();
    if (!tg.configured) {
      res.json({ ok: false, error: 'telegram_secrets_missing' });
      return;
    }

    const user = req.authUser!;
    const { status: ordStatus, data: order } = await firestoreRestGet(
      `orders/${encodeURIComponent(orderId)}`,
      user.token
    );
    if (ordStatus !== 200 || !order) {
      res.status(404).json({ ok: false, error: 'order_not_found' });
      return;
    }

    const sent = await dispatchAdminOrderNotification(workflowDeps, {
      orderId,
      order,
      bearerToken: user.token,
    });
    if (!sent.ok) {
      res.json({ ok: false, error: sent.error || 'telegram_send_failed' });
      return;
    }
    res.json({
      ok: true,
      duplicate: Boolean(sent.duplicate),
      method: sent.method ?? null,
      message_id: sent.messageId ?? null,
      message_ids: sent.messageIds ?? [],
      notes: sent.notes || '',
    });
  });

  // Admin-only: manually resend complete order notification to store manager Telegram chat
  app.post('/api/admin/orders/:orderId/resend-telegram', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const orderId = String(req.params.orderId || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, error: 'invalid_order_id', message: 'شناسه سفارش نامعتبر است.' });
      return;
    }

    const tg = getTelegramConfig();
    if (!tg.configured) {
      res.status(503).json({ ok: false, error: 'telegram_secrets_missing', message: 'تنظیمات ربات تلگرام کامل نیست.' });
      return;
    }

    const serverToken = await getServerInternalAdminToken();
    if (!serverToken) {
      res.status(503).json({ ok: false, error: 'firestore_admin_not_ready', message: 'اتصال داخلی Firestore آماده نیست.' });
      return;
    }

    const { status: ordStatus, data: order } = await firestoreRestGet(
      `orders/${encodeURIComponent(orderId)}`,
      serverToken
    );
    if (ordStatus !== 200 || !order) {
      res.status(404).json({ ok: false, error: 'order_not_found', message: 'سفارش یافت نشد.' });
      return;
    }

    const sent = await dispatchAdminOrderNotification(workflowDeps, {
      orderId,
      order,
      bearerToken: serverToken,
      forceResend: true,
    });
    if (!sent.ok) {
      res.status(502).json({
        ok: false,
        error: sent.error || 'telegram_send_failed',
        message: 'ارسال مجدد اعلان به تلگرام ناموفق بود.',
      });
      return;
    }

    res.json({
      ok: true,
      method: sent.method,
      message_id: sent.messageId ?? null,
      message_ids: sent.messageIds ?? [],
      notes: sent.notes || '',
    });
  });

  // Admin-only read-only diagnostic: inspects exact Firestore doc/rule checks for approving an order (zero PII, zero mutations)
  app.get('/api/admin/orders/:orderId/approve-diagnostic', requireAdminSession, async (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const orderId = String(req.params.orderId || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, authCategory: 'VALIDATION', error: 'invalid_order_id', message: 'شناسه سفارش نامعتبر است.' });
      return;
    }
    const rawTraceId = typeof req.query.traceId === 'string' ? req.query.traceId.trim() : '';
    const traceIdFilter = rawTraceId && /^[a-zA-Z0-9_]{3,32}$/.test(rawTraceId) ? rawTraceId : undefined;
    const authRes = await ensureFreshVerifiedAdminToken(req.adminSession);
    if (!authRes.ok) {
      res.status(503).json({
        ok: false,
        authCategory: 'FIREBASE_AUTH',
        error: authRes.error,
        message: 'اتصال مدیریت به Firestore آماده نیست.',
      });
      return;
    }
    const adminToken = authRes.token;
    const uid = authRes.uid;
    const provider = 'password';
    const adminDoc = await firestoreRestGet(`admins/${encodeURIComponent(uid)}`, adminToken);
    const report = await runApproveOrderDiagnostic(workflowDeps, {
      orderId,
      traceId: traceIdFilter,
      serverToken: adminToken,
      adminUid: uid,
      adminDocStatus: adminDoc.status,
      adminDocData: adminDoc.data,
      adminProvider: provider,
    });
    res.json(report);
  });

  // Admin-only: approve order request after checking requested size availability (reserves stock + unlocks bank card)
  app.post('/api/admin/orders/:orderId/approve-request', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const orderId = String(req.params.orderId || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, authCategory: 'VALIDATION', error: 'invalid_order_id', message: 'شناسه سفارش نامعتبر است.' });
      return;
    }
    const authRes = await ensureFreshVerifiedAdminToken(req.adminSession);
    if (!authRes.ok) {
      const traceId = `auth_${crypto.randomBytes(4).toString('hex')}`;
      console.error(`[approve-request] firebase auth unavailable: trace=${traceId} authCategory=FIREBASE_AUTH reason=${authRes.error} orderId=${orderId}`);
      res.status(503).json({
        ok: false,
        traceId,
        authCategory: 'FIREBASE_AUTH',
        error: authRes.error,
        message: `اتصال مدیریت به Firestore آماده نیست [پیگیری: ${traceId}].`,
      });
      return;
    }
    const note = String(req.body?.note || '').trim().slice(0, 400);
    const result = await executeApproveOrderRequest(workflowDeps, {
      orderId,
      actorLabel: 'مدیر فروشگاه (پنل)',
      note,
      serverToken: authRes.token,
    });
    res.status(result.httpStatus).json(result);
  });

  // Admin-only: reject order request (e.g. out of requested size) & restore any reserved stock
  app.post('/api/admin/orders/:orderId/reject-request', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const orderId = String(req.params.orderId || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, authCategory: 'VALIDATION', error: 'invalid_order_id', message: 'شناسه سفارش نامعتبر است.' });
      return;
    }
    const authRes = await ensureFreshVerifiedAdminToken(req.adminSession);
    if (!authRes.ok) {
      res.status(503).json({ ok: false, authCategory: 'FIREBASE_AUTH', error: authRes.error, message: 'اتصال مدیریت به Firestore آماده نیست.' });
      return;
    }
    const reason = String(req.body?.reason || '').trim().slice(0, 500);
    const result = await executeRejectOrderRequest(workflowDeps, {
      orderId,
      reason,
      actorLabel: 'مدیر فروشگاه (پنل)',
      serverToken: authRes.token,
    });
    res.status(result.httpStatus).json(result);
  });

  // Admin-only: state-machine enforced status update (in_transit, delivered, cancelled, etc.)
  app.post('/api/admin/orders/:orderId/status', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const orderId = String(req.params.orderId || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, authCategory: 'VALIDATION', error: 'invalid_order_id', message: 'شناسه سفارش نامعتبر است.' });
      return;
    }
    const nextStatus = String(req.body?.status || '').trim();
    if (!nextStatus) {
      res.status(400).json({ ok: false, authCategory: 'VALIDATION', error: 'status_required', message: 'وضعیت جدید الزامی است.' });
      return;
    }
    const authRes = await ensureFreshVerifiedAdminToken(req.adminSession);
    if (!authRes.ok) {
      res.status(503).json({ ok: false, authCategory: 'FIREBASE_AUTH', error: authRes.error, message: 'اتصال مدیریت به Firestore آماده نیست.' });
      return;
    }
    const adminToken = authRes.token;
    const result = await executeUpdateOrderStatus(workflowDeps, {
      orderId,
      nextStatus,
      carrier: req.body?.carrier !== undefined ? String(req.body.carrier) : undefined,
      trackingCode: req.body?.trackingCode !== undefined ? String(req.body.trackingCode) : undefined,
      reason: req.body?.reason !== undefined ? String(req.body.reason) : undefined,
      actorLabel: 'مدیر فروشگاه (پنل)',
      serverToken: adminToken,
    });
    res.status(result.httpStatus).json(result);
  });

  // One-time Telegram admin action link endpoints (no DB writes here; actual mutations run via Client SDK runTransaction)
  app.get('/api/admin/telegram-action/:token', requireAdminSession, async (req: AuthedRequest, res) => {
    const token = String(req.params.token || '').trim();
    const inspected = inspectTelegramActionToken(token);
    if (!inspected.ok) {
      const status = inspected.error === 'invalid_token' ? 404 : 410;
      const msg =
        inspected.error === 'already_used'
          ? 'این لینک امن قبلاً استفاده شده است.'
          : inspected.error === 'expired_token'
            ? 'اعتبار این لینک امن به پایان رسیده است.'
            : 'لینک امن نامعتبر است.';
      res.status(status).json({ ok: false, error: inspected.error, message: msg });
      return;
    }
    res.json({
      ok: true,
      orderId: inspected.orderId,
      action: inspected.action,
      expiresAt: inspected.expiresAt,
    });
  });

  app.post('/api/admin/telegram-action/:token/consume', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const token = String(req.params.token || '').trim();
    const consumed = consumeTelegramActionToken(token);
    if (!consumed.ok) {
      const status = consumed.error === 'invalid_token' ? 404 : 410;
      res.status(status).json({ ok: false, error: consumed.error });
      return;
    }
    res.json({ ok: true, orderId: consumed.orderId, action: consumed.action });
  });

  // Post-commit Telegram notification endpoint: strictly read-only on order/stock docs.
  // Verifies the committed Firestore state matches the requested event BEFORE sending any message.
  app.post('/api/admin/orders/:orderId/notify-event', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const orderId = String(req.params.orderId || '').trim();
    const event = String(req.body?.event || '').trim();
    const reason = String(req.body?.reason || '').trim().slice(0, 500);
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, error: 'invalid_order_id' });
      return;
    }
    const allowedEvents = new Set(['approved', 'rejected', 'payment_confirmed', 'payment_rejected', 'shipped']);
    if (!allowedEvents.has(event)) {
      res.status(400).json({ ok: false, error: 'invalid_event' });
      return;
    }
    const tg = getTelegramConfig();
    if (!tg.configured) {
      res.json({ ok: false, customerNotified: false, adminNotified: false, error: 'telegram_not_configured' });
      return;
    }
    // Prefer the caller's live verified Firebase Client Auth ID token (zero dependency on server secrets)
    let readToken = '';
    const clientBearer = extractBearer(req);
    if (clientBearer) {
      try {
        const verified = await verifyFirebaseIdToken(clientBearer);
        if (!verified.isAnonymous && verified.provider === 'password') {
          const adminDoc = await firestoreRestGet(`admins/${encodeURIComponent(verified.uid)}`, verified.token);
          const roleCheck = validateAdminDocForRules(adminDoc.status, adminDoc.data);
          if (roleCheck.ok) {
            readToken = verified.token;
          }
        }
      } catch {
        readToken = '';
      }
    }
    if (!readToken) {
      const authRes = await ensureFreshVerifiedAdminToken(req.adminSession);
      if (!authRes.ok) {
        res.status(503).json({ ok: false, customerNotified: false, adminNotified: false, error: authRes.error });
        return;
      }
      readToken = authRes.token;
    }
    const ordRes = await firestoreRestGet(`orders/${encodeURIComponent(orderId)}`, readToken);
    if (ordRes.status !== 200 || !ordRes.data) {
      res.status(404).json({ ok: false, error: 'order_not_found' });
      return;
    }
    const order = ordRes.data;
    const orderCode = String(order.orderCode || orderId);
    const status = normalizeOrderStatus(String(order.status || ''));
    const payStatus = String(order.paymentStatus || 'unpaid');
    const customerChatId = String(order.telegramChatId || '').trim();
    const storePhone = await getPublicStorePhone();

    // Refuse to emit any confirmation message unless the committed Firestore document matches!
    const stateValid =
      (event === 'approved' && status === 'awaiting_payment') ||
      (event === 'rejected' && status === 'rejected') ||
      (event === 'payment_confirmed' && payStatus === 'paid') ||
      (event === 'payment_rejected' && (status === 'payment_rejected' || payStatus === 'rejected')) ||
      (event === 'shipped' && ['handed_to_carrier', 'shipped', 'in_transit', 'shipping', 'delivered'].includes(status));

    if (!stateValid) {
      res.status(409).json({
        ok: false,
        error: 'state_mismatch',
        message: 'وضعیت واقعی سفارش در دیتابیس با اعلان درخواستی مطابقت ندارد.',
      });
      return;
    }

    const dedupeKey = `tx-notify:${event}:${orderId}`;
    if (event !== 'approved' && isRecentEvent(dedupeKey)) {
      res.json({
        ok: true,
        duplicate: true,
        state: customerChatId ? 'sent' : 'customer_not_linked',
        customerLinked: Boolean(customerChatId),
        customerNotified: false,
        adminNotified: false,
      });
      return;
    }
    if (event !== 'approved') {
      markEventSent(dedupeKey, 30_000);
    }

    let customerNotified = false;
    let customerMessageId: number | null = null;
    let customerError: string | null = null;
    let customerErrorMessageFa: string | null = null;
    let deliveryState: 'pending' | 'sent' | 'failed' | 'customer_not_linked' = customerChatId
      ? 'pending'
      : 'customer_not_linked';
    let duplicateDelivery = false;

    if (event === 'approved') {
      const delivery = await deliverCustomerPaymentRequest(
        {
          firestoreRestGet,
          createTelegramLogIdempotent,
          getBankPaymentSettings,
          getTelegramToken: () => tg.token,
          getPublicStorePhone,
        },
        {
          orderId,
          order,
          bearerToken: readToken,
        }
      );
      deliveryState = delivery.state;
      customerNotified = delivery.customerNotified;
      customerMessageId = delivery.messageId;
      customerError = delivery.error;
      customerErrorMessageFa = delivery.errorMessageFa;
      duplicateDelivery = delivery.duplicate;
    } else if (customerChatId) {
      let msgText = '';
      if (event === 'rejected') {
        msgText = buildCustomerRequestRejectedMessage({
          orderCode,
          reason: reason || String(order.rejectReason || ''),
          storePhone,
        });
      } else if (event === 'payment_confirmed') {
        msgText = buildCustomerPaymentConfirmedMessage({
          orderCode,
          paymentRef: String(order.paymentRef || ''),
        });
      } else if (event === 'payment_rejected') {
        msgText = buildCustomerReceiptRejectedMessage({
          orderCode,
          reason: reason || String(order.rejectReason || order.paymentAdminNote || 'رسید نامعتبر'),
          storePhone,
        });
      } else if (event === 'shipped') {
        const carrier = String(order.carrier || 'post');
        const trackingCode = String(order.trackingCode || '');
        if (trackingCode) {
          msgText = buildCustomerShippedMessage({
            orderCode,
            carrier,
            trackingCode,
            trackingUrl: resolveCarrierTrackingUrl(carrier),
          });
        }
      }

      if (msgText) {
        const sent = await tgSendText(tg.token, customerChatId, msgText);
        customerNotified = sent.ok;
        customerMessageId = sent.messageId ?? null;
        deliveryState = sent.ok ? 'sent' : 'failed';
        if (!sent.ok) {
          customerError = sent.error || 'telegram_send_failed';
          customerErrorMessageFa = mapTelegramErrorToPersian(customerError);
        }
      }
    }

    let adminNotified = false;
    if (tg.chatId && !duplicateDelivery) {
      const eventLabel: Record<string, string> = {
        approved: 'موجودی تأیید شد و وارد انتظار پرداخت گردید',
        rejected: 'درخواست سفارش رد شد',
        payment_confirmed: 'پرداخت تأیید شد و مهلت ارسال ۲۴ ساعته آغاز شد',
        payment_rejected: 'رسید پرداخت رد شد',
        shipped: `تحویل شرکت حمل (${esc(String(order.carrier || ''))} / کد رهگیری: <code>${esc(String(order.trackingCode || ''))}</code>) ثبت شد`,
      };
      const admText = [
        `✅ <b>به‌روزرسانی سفارش ${esc(orderCode)}</b>`,
        eventLabel[event],
        deliveryState === 'customer_not_linked'
          ? 'ℹ️ مشتری هنوز به ربات متصل نشده است.'
          : customerNotified
            ? '📩 پیام مشتری با موفقیت ارسال شد.'
            : `⚠️ ارسال پیام به تلگرام مشتری ناموفق بود${customerErrorMessageFa ? `: ${esc(customerErrorMessageFa)}` : '.'}`,
      ].join('\n');
      const admSent = await tgSendText(tg.token, tg.chatId, admText).catch(() => ({ ok: false }));
      adminNotified = admSent.ok;
    }

    res.json({
      ok: true,
      duplicate: duplicateDelivery,
      state: deliveryState,
      customerLinked: Boolean(customerChatId),
      customerNotified,
      customerMessageId,
      customerError,
      customerErrorMessageFa,
      adminNotified,
    });
  });

  // Admin-only batched Telegram payment-request delivery status lookup (no N+1)
  app.post('/api/admin/orders/telegram-status', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const rawIds = Array.isArray(req.body?.orderIds) ? req.body.orderIds : [];
    const orderIds = rawIds
      .map((x: unknown) => String(x || '').trim())
      .filter((id: string) => /^[a-zA-Z0-9_\-]{1,128}$/.test(id))
      .slice(0, 100);
    if (orderIds.length === 0) {
      res.json({ ok: true, statuses: {} });
      return;
    }
    const authRes = await ensureFreshVerifiedAdminToken(req.adminSession);
    if (!authRes.ok) {
      res.status(503).json({ ok: false, error: authRes.error, statuses: {} });
      return;
    }
    const token = authRes.token;
    const [logsRes, ordersRes] = await Promise.all([
      firestoreRestListDocs('telegramLogs', token, 300, 3),
      Promise.all(orderIds.map((oid: string) => firestoreRestGet(`orders/${encodeURIComponent(oid)}`, token))),
    ]);
    const allLogs = logsRes.ok ? logsRes.docs : [];
    const statuses: Record<string, OrderPaymentNotificationStatus> = {};
    orderIds.forEach((oid: string, idx: number) => {
      const ord = ordersRes[idx];
      const data = ord?.status === 200 && ord.data ? ord.data : null;
      if (!data) return;
      statuses[oid] = summarizeOrderPaymentLogs({
        orderId: oid,
        customerLinked: Boolean(String(data.telegramChatId || '').trim()),
        orderStatus: String(data.status || ''),
        paymentStatus: String(data.paymentStatus || 'unpaid'),
        logs: allLogs,
      });
    });
    res.json({ ok: true, statuses });
  });

  // Admin-only authorized resend for payment-request notification (with duplicate guard)
  app.post('/api/admin/orders/:orderId/resend-payment-request', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const orderId = String(req.params.orderId || '').trim();
    const forceResend = Boolean(req.body?.forceResend);
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, error: 'invalid_order_id', message: 'شناسه سفارش معتبر نیست.' });
      return;
    }
    const rate = adminResendLimiter.hit(`resend:${orderId}`);
    if (!rate.allowed) {
      res.status(429).json({
        ok: false,
        error: 'rate_limited',
        message: 'لطفاً چند لحظه صبر کنید و دوباره برای ارسال مجدد تلاش کنید.',
      });
      return;
    }
    const authRes = await ensureFreshVerifiedAdminToken(req.adminSession);
    if (!authRes.ok) {
      res.status(503).json({ ok: false, error: authRes.error, message: 'اتصال داخلی مدیریت دیتابیس آماده نیست.' });
      return;
    }
    const token = authRes.token;
    const ordRes = await firestoreRestGet(`orders/${encodeURIComponent(orderId)}`, token);
    if (ordRes.status !== 200 || !ordRes.data) {
      res.status(404).json({ ok: false, error: 'order_not_found', message: 'سفارش یافت نشد.' });
      return;
    }
    const delivery = await deliverCustomerPaymentRequest(
      {
        firestoreRestGet,
        createTelegramLogIdempotent,
        getBankPaymentSettings,
        getTelegramToken: () => getTelegramConfig().token,
        getPublicStorePhone,
      },
      {
        orderId,
        order: ordRes.data,
        bearerToken: token,
        forceResend,
      }
    );
    const httpStatus = delivery.state === 'failed' ? 502 : 200;
    res.status(httpStatus).json({
      ok: delivery.state !== 'failed',
      ...delivery,
      message:
        delivery.state === 'customer_not_linked'
          ? 'مشتری هنوز به ربات تلگرام متصل نشده است. به‌محض زدن Start در ربات، پیام پرداخت ارسال می‌شود.'
          : delivery.duplicate
            ? 'پیام درخواست پرداخت قبلاً با موفقیت ارسال شده است (از ارسال تکراری جلوگیری شد).'
            : delivery.customerNotified
              ? 'پیام درخواست پرداخت و اطلاعات کارت با موفقیت به تلگرام مشتری ارسال شد.'
              : delivery.errorMessageFa || 'ارسال پیام تلگرام ناموفق بود.',
    });
  });

  // Notifications 3 & 4: Payment Confirmed & Order Shipped (Admin-only, verified from Firestore!)
  app.post('/api/telegram/order-event', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const orderId = String(req.body?.orderId || '').trim();
    const eventType = String(req.body?.type || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, error: 'invalid_order_id' });
      return;
    }
    if (eventType !== 'payment_confirmed' && eventType !== 'order_shipped') {
      res.status(400).json({ ok: false, error: 'invalid_event_type' });
      return;
    }

    const tg = getTelegramConfig();
    if (!tg.configured) {
      res.json({ ok: false, error: 'telegram_secrets_missing' });
      return;
    }

    const adminToken = req.adminSession ? await getValidAdminFirebaseToken(req.adminSession) : '';
    if (!adminToken) {
      res.status(503).json({
        ok: false,
        error: 'firestore_admin_auth_not_configured',
        message: 'اتصال مدیریتی سرور به Firestore هنوز پیکربندی نشده است.',
      });
      return;
    }

    const { status: ordStatus, data: order } = await firestoreRestGet(
      `orders/${encodeURIComponent(orderId)}`,
      adminToken
    );
    if (ordStatus !== 200 || !order) {
      res.status(404).json({ ok: false, error: 'order_not_found' });
      return;
    }

    if (eventType === 'payment_confirmed' && order.paymentStatus !== 'paid') {
      res.status(409).json({
        ok: false,
        error: 'order_not_paid',
        message: 'این سفارش در Firestore به‌عنوان پرداخت‌شده ثبت نشده است.',
      });
      return;
    }

    if (
      eventType === 'order_shipped' &&
      (order.paymentStatus !== 'paid' || !['handed_to_carrier', 'in_transit', 'shipping'].includes(String(order.status)))
    ) {
      res.status(409).json({
        ok: false,
        error: 'order_not_shippable',
        message: 'فقط سفارش‌های پرداخت‌شده و تحویل‌داده‌شده به شرکت حمل قابل ارسال اعلان هستند.',
      });
      return;
    }

    const eventId = `${eventType}-${orderId}`;
    if (isRecentEvent(eventId) || inFlightTelegramEvents.has(eventId)) {
      res.json({ ok: true, duplicate: true });
      return;
    }
    const existingLog = await firestoreRestGet(`telegramLogs/${encodeURIComponent(eventId)}`, adminToken);
    if (existingLog.status === 200 && existingLog.data) {
      markEventSent(eventId);
      res.json({ ok: true, duplicate: true });
      return;
    }

    const { caption, extra, imageUrls } = buildCaption({
      type: eventType,
      orderId,
      orderCode: String(order.orderCode || ''),
      total: Number(order.total || 0),
      paymentRef: String(order.paymentRef || ''),
      carrier: String(order.carrier || ''),
      shippingMethod: String(order.shippingMethod || ''),
      trackingCode: String(order.trackingCode || ''),
      handedToCarrierAt: order.handedToCarrierAt ? String(order.handedToCarrierAt) : null,
      customer: {
        name: String(order.customerName || ''),
      },
    });

    inFlightTelegramEvents.add(eventId);
    try {
      const sent = await sendTelegram({
        token: tg.token,
        chatId: tg.chatId,
        caption,
        extra,
        imageUrls,
      });

      if (!sent.ok) {
        res.json({ ok: false, error: sent.error || 'telegram_send_failed' });
        return;
      }

      markEventSent(eventId);
      await createTelegramLogIdempotent(
        eventId,
        eventType,
        adminToken,
        orderId,
        sent.messageId ? `sent:${sent.messageId}` : 'sent'
      );

      res.json({
        ok: true,
        method: sent.method,
        message_id: sent.messageId ?? null,
        message_ids: sent.messageIds ?? [],
        notes: sent.notes || '',
      });
    } finally {
      inFlightTelegramEvents.delete(eventId);
    }
  });

  // ===========================================================================
  // 7) TELEGRAM PAYMENT AUTOMATION, DEEP LINKS, WEBHOOK & ORDER LIFECYCLE
  // ===========================================================================

  // 7A) Generate Secure Deep Link Token for Customer Order (Zero PII in URL)
  app.post('/api/telegram/payment-link', requireCustomerOrAdmin, async (req: AuthedRequest, res) => {
    const ip = getClientIp(req);
    const rate = paymentLinkLimiter.hit(`paylink:${ip}`);
    if (!rate.allowed) {
      res.status(429).json({ ok: false, error: 'rate_limited', message: 'تعداد درخواست‌ها بیش از حد مجاز است.' });
      return;
    }

    const orderId = String(req.body?.orderId || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, error: 'invalid_order_id', message: 'شناسه سفارش معتبر نیست.' });
      return;
    }

    const tg = getTelegramConfig();
    if (!tg.token) {
      res.status(503).json({
        ok: false,
        error: 'telegram_not_configured',
        message: 'اتصال ربات تلگرام فروشگاه روی سرور تنظیم نشده است.',
      });
      return;
    }

    const user = req.authUser!;
    const { status: ordStatus, data: order } = await firestoreRestGet(
      `orders/${encodeURIComponent(orderId)}`,
      user.token
    );
    if (ordStatus !== 200 || !order) {
      res.status(404).json({ ok: false, error: 'order_not_found', message: 'سفارش یافت نشد.' });
      return;
    }

    const orderStatus = String(order.status || 'awaiting_admin_confirmation');
    const paymentStatus = String(order.paymentStatus || 'unpaid');
    if (isCancelledOrRejectedStatus(orderStatus)) {
      res.status(409).json({
        ok: false,
        error: 'order_closed',
        message:
          normalizeOrderStatus(orderStatus) === 'rejected'
            ? 'این درخواست سفارش توسط مدیریت رد شده است و امکان دریافت شماره کارت برای آن وجود ندارد.'
            : 'این سفارش لغو یا منقضی شده است.',
      });
      return;
    }
    if (paymentStatus === 'paid') {
      res.status(409).json({ ok: false, error: 'order_already_paid', message: 'پرداخت این سفارش قبلاً تأیید شده است.' });
      return;
    }

    const serverToken = await getServerInternalAdminToken();
    if (!serverToken) {
      res.status(503).json({
        ok: false,
        error: 'firestore_admin_not_ready',
        message: 'اتصال داخلی سرور برای ساخت لینک امن ربات هنوز آماده نیست.',
      });
      return;
    }

    const linkRes = await createOrderTelegramDeepLink(workflowDeps, {
      orderId,
      orderCode: String(order.orderCode || ''),
      customerUid: String(order.customerUid || user.uid),
      bearerToken: serverToken,
    });
    if (!linkRes.ok || !linkRes.deepLink) {
      res.status(502).json({
        ok: false,
        error: linkRes.error || 'payment_link_store_failed',
        message: 'ساخت لینک اتصال به ربات تلگرام ناموفق بود.',
      });
      return;
    }

    res.json({
      ok: true,
      botUsername: linkRes.botUsername,
      deepLink: linkRes.deepLink,
      expiresAt: linkRes.expiresAt,
      orderStatus,
    });
  });

  function isAiStudioHostOrUrl(urlOrHost: string): boolean {
    const val = String(urlOrHost || '').trim();
    if (!val) return false;
    try {
      const host = /^https?:\/\//i.test(val) ? new URL(val).host.toLowerCase() : val.toLowerCase();
      return /^ais-(dev|pre)-/i.test(host);
    } catch {
      return /^https?:\/\/ais-(dev|pre)-/i.test(val);
    }
  }

  const telegramPollingState: {
    mode: 'polling' | 'webhook' | 'inactive' | 'foreign_webhook_conflict';
    running: boolean;
    startedAt: string | null;
    lastPollAt: string | null;
    lastUpdateAt: string | null;
    lastOffset: number | null;
    processedCount: number;
    lastError: string | null;
    foreignWebhookUrl: string | null;
  } = {
    mode: 'inactive',
    running: false,
    startedAt: null,
    lastPollAt: null,
    lastUpdateAt: null,
    lastOffset: null,
    processedCount: 0,
    lastError: null,
    foreignWebhookUrl: null,
  };
  let telegramPollingAbort: AbortController | null = null;
  let telegramPollingLoopPromise: Promise<void> | null = null;

  function stopTelegramPollingLoop(): void {
    if (telegramPollingAbort) {
      telegramPollingAbort.abort(new Error('polling_stopped'));
      telegramPollingAbort = null;
    }
    telegramPollingState.running = false;
  }

  async function processTelegramUpdate(
    rawUpdate: TelegramUpdate
  ): Promise<{ statusCode: number; body: Record<string, unknown> }> {
    const tg = getTelegramConfig();
    if (!tg.token) {
      return { statusCode: 503, body: { ok: false, error: 'telegram_not_configured' } };
    }

    const update = rawUpdate;
    const updateId = typeof update?.update_id === 'number' ? update.update_id : NaN;
    if (!Number.isFinite(updateId)) {
      return { statusCode: 400, body: { ok: false, error: 'invalid_update' } };
    }

    // -----------------------------------------------------------------------
    // 0) Admin Inline Keyboard Actions (callback_query from configured admin chat)
    // -----------------------------------------------------------------------
    if (update.callback_query?.id) {
      const cb = update.callback_query;
      const cbId = String(cb.id);
      const cbFrom = cb.from;
      const cbFromId = String(cbFrom?.id ?? '').trim();
      const cbChatId = String(cb.message?.chat?.id ?? '').trim();
      const cbChatType = String((cb.message?.chat as { type?: string } | undefined)?.type || '').toLowerCase();
      const expectedChatId = String(tg.chatId || '').trim();
      const cbChatUsername = String((cb.message?.chat as { username?: string } | undefined)?.username || '').trim();
      const matchesAdminChat =
        Boolean(expectedChatId) &&
        (cbChatId === expectedChatId ||
          (expectedChatId.startsWith('@') &&
            Boolean(cbChatUsername) &&
            `@${cbChatUsername.toLowerCase()}` === expectedChatId.toLowerCase()));

      // Optional explicit admin user allowlist (comma-separated Telegram numeric user IDs)
      const allowedAdminUserIds = new Set(
        String(process.env.TELEGRAM_ADMIN_USER_IDS || '')
          .split(',')
          .map((s) => s.trim())
          .filter((s) => /^\d+$/.test(s))
      );

      let isAuthorizedCallback = Boolean(cbFromId && !cbFrom?.is_bot && matchesAdminChat);
      if (isAuthorizedCallback && allowedAdminUserIds.size > 0 && !allowedAdminUserIds.has(cbFromId)) {
        isAuthorizedCallback = false;
      }
      if (isAuthorizedCallback && cbChatType === 'private' && !expectedChatId.startsWith('@') && cbFromId !== expectedChatId) {
        isAuthorizedCallback = false;
      }
      if (isAuthorizedCallback && (cbChatType === 'group' || cbChatType === 'supergroup')) {
        const member = await tgGetChatMember(tg.token, cbChatId, cbFromId);
        if (!member.ok || !member.isAdmin) {
          isAuthorizedCallback = false;
        }
      }

      if (!isAuthorizedCallback) {
        await tgAnswerCallbackQuery(tg.token, cbId, 'دسترسی غیرمجاز برای این عملیات.', true).catch(() => {});
        return { statusCode: 200, body: { ok: true, ignored: 'unauthorized_callback' } };
      }

      if (inFlightWebhookUpdates.has(updateId)) {
        return { statusCode: 200, body: { ok: true, duplicate: true } };
      }
      inFlightWebhookUpdates.add(updateId);
      try {
        const authRes = await ensureFreshVerifiedAdminToken();
        if (!authRes.ok) {
          await tgAnswerCallbackQuery(tg.token, cbId, 'اتصال داخلی پایگاه داده آماده نیست.', true).catch(() => {});
          return { statusCode: 200, body: { ok: false, error: authRes.error } };
        }
        const serverToken = authRes.token;
        const dedupRes = await firestoreRestCreate(
          `telegramUpdates/upd_${updateId}`,
          { updateId, kind: 'callback_query' },
          serverToken,
          ['createdAt']
        );
        if (dedupRes.duplicate) {
          await tgAnswerCallbackQuery(tg.token, cbId, 'این درخواست قبلاً پردازش شده است.').catch(() => {});
          return { statusCode: 200, body: { ok: true, duplicate: true } };
        }

        const rawData = String(cb.data || '').trim();
        const actorName = cbFrom?.username ? `@${cbFrom.username}` : String(cbFrom?.first_name || 'مدیر تلگرام');
        const actorLabel = `مدیر (تلگرام: ${actorName})`;
        const [action, rawOrderId] = rawData.split(':');
        const cbOrderId = String(rawOrderId || '').trim();
        if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(cbOrderId)) {
          await tgAnswerCallbackQuery(tg.token, cbId, 'شناسه سفارش معتبر نیست.', true).catch(() => {});
          return { statusCode: 200, body: { ok: true, handled: 'invalid_callback_data' } };
        }

        if (action === 'ord_approve' || action === 'ord_reject') {
          const isApprove = action === 'ord_approve';
          const mappedAction: TelegramAdminAction = isApprove ? 'approve_order' : 'reject_order';
          const actionUrl = createAdminActionUrlFor(cbOrderId, mappedAction);
          await tgAnswerCallbackQuery(
            tg.token,
            cbId,
            'برای امنیت بیشتر، عملیات از طریق لینک یک‌بارمصرف در پنل مدیریت انجام می‌شود.',
            false
          ).catch(() => {});

          const msgLines = [
            isApprove
              ? `🔐 <b>تأیید سفارش <code>${esc(cbOrderId)}</code> فقط در پنل مدیریت انجام می‌شود</b>`
              : `🔐 <b>رد سفارش <code>${esc(cbOrderId)}</code> فقط در پنل مدیریت انجام می‌شود</b>`,
            'برای حفظ امنیت و جلوگیری از خطای دسترسی، هیچ تغییری روی دیتابیس یا موجودی انجام نشد.',
            actionUrl
              ? 'با لینک امن یک‌بارمصرف زیر (اعتبار ۱۵ دقیقه) وارد پنل شوید و عملیات را تأیید کنید:'
              : 'لطفاً وارد پنل مدیریت (تب سفارش‌ها) شوید و عملیات را تکمیل کنید.',
          ];
          await tgSendText(
            tg.token,
            cbChatId,
            msgLines.join('\n'),
            actionUrl
              ? {
                  inline_keyboard: [
                    [{ text: isApprove ? '🔐 تأیید سفارش در پنل' : '❌ رد سفارش در پنل', url: actionUrl }],
                  ],
                }
              : undefined
          ).catch(() => {});
          return {
            statusCode: 200,
            body: {
              ok: true,
              handled: isApprove ? 'callback_approve_redirect_link' : 'callback_reject_redirect_link',
              orderId: cbOrderId,
              dbMutated: false,
            },
          };
        }

        if (action === 'ord_details') {
          const ordRes = await firestoreRestGet(`orders/${encodeURIComponent(cbOrderId)}`, serverToken);
          if (ordRes.status !== 200 || !ordRes.data) {
            await tgAnswerCallbackQuery(tg.token, cbId, 'سفارش یافت نشد.', true).catch(() => {});
            await tgSendText(
              tg.token,
              cbChatId,
              `⚠️ اطلاعات سفارش با شناسه <code>${esc(cbOrderId)}</code> در پایگاه داده یافت نشد.`
            ).catch(() => {});
            return { statusCode: 200, body: { ok: true, handled: 'callback_details_not_found' } };
          }
          const ord = ordRes.data;
          const items = await loadOrderTelegramItems(workflowDeps, ord, serverToken, true);
          const itemLines = items.map(
            (it, idx) =>
              `${idx + 1}) ${esc(it.name)} | سایز: <b>${esc(it.size)}</b>${it.color ? ` | رنگ: ${esc(it.color)}` : ''} | تعداد: ${it.qty}${it.liveStock != null ? ` (موجودی سایت: ${it.liveStock})` : ''}${it.measurements ? `\n   📏 اندازه‌ها: ${esc(it.measurements)}` : ''}`
          );
          const measSummary =
            String(ord.measurements || '').trim() ||
            items.map((it) => it.measurements).filter(Boolean).join(' | ');
          const detailText = [
            `🔍 <b>جزئیات درخواست ${esc(ord.orderCode || cbOrderId)}</b>`,
            `👤 مشتری: ${esc(ord.customerName || '—')} | 📞 ${esc(ord.phone || '—')}`,
            `📍 آدرس: ${esc(ord.address || '—')}`,
            ord.postalCode ? `📮 کد پستی: <code>${esc(ord.postalCode)}</code>` : '',
            measSummary ? `📐 اندازه‌های عددی مشتری: <b>${esc(measSummary)}</b>` : '',
            ...itemLines,
            `💰 جمع کل: <b>${Number(ord.total || 0).toLocaleString('en-US')} تومان</b>`,
          ]
            .filter(Boolean)
            .join('\n');
          await tgSendText(tg.token, cbChatId, detailText);
          await tgAnswerCallbackQuery(tg.token, cbId, 'جزئیات ارسال شد.').catch(() => {});
          return { statusCode: 200, body: { ok: true, handled: 'callback_details', orderId: cbOrderId } };
        }

        if (action === 'pay_approve' || action === 'pay_reject') {
          const isApprove = action === 'pay_approve';
          const mappedAction: TelegramAdminAction = isApprove ? 'approve_payment' : 'reject_payment';
          const actionUrl = createAdminActionUrlFor(cbOrderId, mappedAction);
          await tgAnswerCallbackQuery(
            tg.token,
            cbId,
            'برای امنیت بیشتر، بررسی پرداخت از طریق لینک یک‌بارمصرف در پنل مدیریت انجام می‌شود.',
            false
          ).catch(() => {});

          const msgLines = [
            isApprove
              ? `🔐 <b>تأیید پرداخت سفارش <code>${esc(cbOrderId)}</code> فقط در پنل مدیریت انجام می‌شود</b>`
              : `🔐 <b>رد رسید سفارش <code>${esc(cbOrderId)}</code> فقط در پنل مدیریت انجام می‌شود</b>`,
            isApprove
              ? '⚠️ تصویر رسید به تنهایی اثبات واریز نیست. پیش از تأیید، واریز واقعی در حساب بانکی فروشگاه را بررسی و شماره پیگیری بانکی را در پنل وارد کنید.'
              : 'هیچ تغییری در دیتابیس انجام نشده است تا مدیر احرازشده در پنل عملیات را تکمیل کند.',
            actionUrl
              ? 'با لینک امن یک‌بارمصرف زیر (اعتبار ۱۵ دقیقه) وارد پنل شوید:'
              : 'لطفاً وارد پنل مدیریت (تب پرداخت‌ها و رسیدها) شوید.',
          ];
          await tgSendText(
            tg.token,
            cbChatId,
            msgLines.join('\n'),
            actionUrl
              ? {
                  inline_keyboard: [
                    [{ text: isApprove ? '🔐 تأیید پرداخت در پنل' : '❌ رد رسید در پنل', url: actionUrl }],
                  ],
                }
              : undefined
          ).catch(() => {});
          return {
            statusCode: 200,
            body: {
              ok: true,
              handled: isApprove ? 'callback_pay_approve_redirect_link' : 'callback_pay_reject_redirect_link',
              orderId: cbOrderId,
              dbMutated: false,
            },
          };
        }

        await tgAnswerCallbackQuery(tg.token, cbId, 'عملیات ناشناخته است.').catch(() => {});
        return { statusCode: 200, body: { ok: true, ignored: 'unknown_callback_action' } };
      } catch (cbErr) {
        const errMsg = cbErr instanceof Error ? cbErr.message : 'callback_processing_error';
        await tgAnswerCallbackQuery(tg.token, cbId, 'خطا در پردازش عملیات دکمه رخ داد.', true).catch(() => {});
        await tgSendText(
          tg.token,
          cbChatId,
          buildAdminSystemErrorMessage({
            context: 'پردازش دکمه شیشه‌ای سفارش در تلگرام',
            detail: errMsg,
          })
        ).catch(() => {});
        return { statusCode: 500, body: { ok: false, error: 'callback_processing_error' } };
      } finally {
        inFlightWebhookUpdates.delete(updateId);
      }
    }

    // Ignore non-private chats (only process direct customer messages to the bot)
    const message = update.message;
    if (!message || !message.from?.id || !message.chat?.id || message.from.is_bot) {
      return { statusCode: 200, body: { ok: true, ignored: true } };
    }
    if (message.chat.type && message.chat.type !== 'private') {
      return { statusCode: 200, body: { ok: true, ignored: 'non_private_chat' } };
    }

    const telegramUserId = String(message.from.id);
    const telegramChatId = String(message.chat.id);
    const telegramUsername = String(message.from.username || '').trim();

    // Per-user rate limit
    const userRate = telegramUserLimiter.hit(`tg-user:${telegramUserId}`);
    if (!userRate.allowed) {
      return { statusCode: 200, body: { ok: true, rateLimited: true } };
    }

    // In-flight + persistent Update ID deduplication
    if (inFlightWebhookUpdates.has(updateId)) {
      return { statusCode: 200, body: { ok: true, duplicate: true } };
    }
    inFlightWebhookUpdates.add(updateId);

    try {
      const serverToken = await getServerInternalAdminToken();
      if (!serverToken) {
        await tgSendText(
          tg.token,
          telegramChatId,
          'در حال حاضر سرویس ثبت پرداخت به‌طور موقت در دسترس نیست. لطفاً چند دقیقه دیگر دوباره تلاش کنید یا با پشتیبانی فروشگاه تماس بگیرید.'
        );
        if (tg.chatId) {
          await tgSendText(
            tg.token,
            tg.chatId,
            buildAdminSystemErrorMessage({
              context: 'Webhook پرداخت تلگرامی',
              detail: 'توکن داخلی مدیریت Firestore روی سرور آماده نیست.',
            })
          );
        }
        return { statusCode: 200, body: { ok: false, error: 'firestore_admin_not_ready' } };
      }

      const dedupRes = await firestoreRestCreate(
        `telegramUpdates/upd_${updateId}`,
        {
          updateId,
          kind: message.photo || message.document ? 'media' : 'text',
        },
        serverToken,
        ['createdAt']
      );
      if (dedupRes.duplicate) {
        return { statusCode: 200, body: { ok: true, duplicate: true } };
      }
      if (!dedupRes.ok) {
        return { statusCode: 503, body: { ok: false, error: 'dedup_store_unavailable' } };
      }

      const text = String(message.text || '').trim();
      const storePhone = await getPublicStorePhone();

      // ---------------------------------------------------------------------
      // FLOW 1: /start [TOKEN]
      // ---------------------------------------------------------------------
      if (text.startsWith('/start')) {
        const startPayload = text.replace(/^\/start(?:@[a-zA-Z0-9_]+)?\s*/i, '').trim();

        if (!startPayload) {
          const existingSession = await firestoreRestGet(
            `telegramCustomerSessions/tg_${encodeURIComponent(telegramUserId)}`,
            serverToken
          );
          if (existingSession.status === 200 && existingSession.data?.orderId) {
            const ordRes = await firestoreRestGet(
              `orders/${encodeURIComponent(String(existingSession.data.orderId))}`,
              serverToken
            );
            const curSt = ordRes.status === 200 && ordRes.data ? String(ordRes.data.status || '') : '';
            const curPay = ordRes.status === 200 && ordRes.data ? String(ordRes.data.paymentStatus || '') : '';
            if (curSt === 'awaiting_admin_confirmation' || curSt === 'new') {
              await tgSendText(
                tg.token,
                telegramChatId,
                buildCustomerPendingApprovalMessage({
                  orderCode: String(existingSession.data.orderCode),
                  storePhone,
                })
              );
            } else if (allowsBankCardDispatch(curSt, curPay)) {
              await tgSendText(
                tg.token,
                telegramChatId,
                `سلام 👋\nسفارش تأییدشده شما در ربات: <b>${esc(existingSession.data.orderCode)}</b>\n\nاگر واریز را انجام داده‌اید، تصویر واضح رسید پرداخت را همینجا ارسال کنید.`
              );
            } else {
              await tgSendText(
                tg.token,
                telegramChatId,
                `سلام 👋\nآخرین سفارش ثبت‌شده شما: <b>${esc(existingSession.data.orderCode)}</b>\nبرای پیگیری وضعیت می‌توانید از بخش «پیگیری سفارش» در سایت اقدام کنید.\n\n☎️ پشتیبانی: ${esc(storePhone)}`
              );
            }
          } else {
            await tgSendText(
              tg.token,
              telegramChatId,
              `سلام 👋 به ربات رسمی فروشگاه NOVA SPORT خوش آمدید.\n\nپس از ثبت درخواست سفارش در وب‌سایت، می‌توانید از طریق دکمه «اتصال به بات تلگرام برای دریافت پیام‌های سفارش و ارسال رسید پرداخت» به ربات متصل شوید تا به‌محض تأیید موجودی سایز توسط مدیر، شماره کارت برای شما ارسال شود.\n\n☎️ پشتیبانی: ${esc(storePhone)}`
            );
          }
          return { statusCode: 200, body: { ok: true, handled: 'start_no_token' } };
        }

        if (!/^[a-zA-Z0-9_\-]{20,64}$/.test(startPayload)) {
          await tgSendText(
            tg.token,
            telegramChatId,
            `لینک اتصال معتبر نیست ❌\nلطفاً از طریق دکمه «اتصال به بات تلگرام برای دریافت پیام‌های سفارش و ارسال رسید پرداخت» در صفحه سفارش وب‌سایت وارد شوید.\n\n☎️ پشتیبانی: ${esc(storePhone)}`
          );
          return { statusCode: 200, body: { ok: true, handled: 'invalid_token_format' } };
        }

        const tokenHash = hashTelegramLinkToken(startPayload);
        const linkDoc = await firestoreRestGetWithMeta(`telegramOrderLinks/${tokenHash}`, serverToken);
        const orderId = linkDoc.status === 200 && linkDoc.data ? String(linkDoc.data.orderId || '') : '';
        const orderDoc = orderId
          ? await firestoreRestGetWithMeta(`orders/${encodeURIComponent(orderId)}`, serverToken)
          : { status: 404, data: null as Record<string, unknown> | null, updateTime: undefined };

        const validation = validateTelegramLinkAttempt({
          chatType: String(message.chat.type || 'private'),
          startPayload,
          telegramUserId,
          linkDoc: linkDoc.status === 200 ? linkDoc.data : null,
          orderDoc: orderDoc.status === 200 ? orderDoc.data : null,
        });

        if (!validation.ok || !orderDoc.data || !linkDoc.data) {
          await tgSendText(
            tg.token,
            telegramChatId,
            `${esc(validation.messageFa || 'این لینک اتصال معتبر نیست.')} ❌\n☎️ پشتیبانی فروشگاه: ${esc(storePhone)}`
          );
          return { statusCode: 200, body: { ok: true, handled: validation.code || 'link_rejected' } };
        }

        const order = orderDoc.data;
        const orderCode = String(order.orderCode || linkDoc.data.orderCode || '');
        const orderStatus = String(order.status || 'awaiting_admin_confirmation');
        const paymentStatus = String(order.paymentStatus || 'unpaid');
        const normalizedStatus = normalizeOrderStatus(orderStatus);
        const boundUserId = order.telegramUserId ? String(order.telegramUserId) : '';
        const isFirstBind = !boundUserId;

        if (validation.action === 'link') {
          // Atomic single-use token consumption + order link + customer session binding
          const orderPatchData: Record<string, unknown> = {
            telegramUserId,
            telegramChatId,
            telegramUsername: telegramUsername.slice(0, 80),
            ...(isFirstBind
              ? {
                  statusHistory: appendOrderHistory(order.statusHistory, {
                    type: 'telegram_link',
                    from: orderStatus,
                    to: orderStatus,
                    by: 'ربات تلگرام',
                    note: 'مشتری از طریق لینک یک‌بارمصرف اختصاصی به ربات تلگرام متصل شد',
                  }),
                }
              : {}),
          };
          const orderUpdatePaths = Object.keys(orderPatchData);
          const linkPatchData: Record<string, unknown> = {
            used: true,
            telegramUserId,
            telegramChatId,
          };

          const commitWrites: Array<Record<string, unknown>> = [
            {
              update: {
                name: `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/telegramOrderLinks/${tokenHash}`,
                fields: encodeFsFields(linkPatchData),
              },
              updateMask: { fieldPaths: Object.keys(linkPatchData) },
              updateTransforms: [
                { fieldPath: 'usedAt', setToServerValue: 'REQUEST_TIME' },
                { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
              ],
              ...(linkDoc.updateTime ? { currentDocument: { updateTime: linkDoc.updateTime } } : {}),
            },
            {
              update: {
                name: `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/orders/${encodeURIComponent(orderId)}`,
                fields: encodeFsFields(orderPatchData),
              },
              updateMask: { fieldPaths: orderUpdatePaths },
              updateTransforms: [
                ...(isFirstBind ? [{ fieldPath: 'telegramLinkedAt', setToServerValue: 'REQUEST_TIME' }] : []),
                { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
              ],
              ...(orderDoc.updateTime ? { currentDocument: { updateTime: orderDoc.updateTime } } : {}),
            },
            {
              update: {
                name: `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/telegramCustomerSessions/tg_${encodeURIComponent(telegramUserId)}`,
                fields: encodeFsFields({
                  telegramUserId,
                  telegramChatId,
                  orderId,
                  orderCode,
                }),
              },
              updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
            },
          ];

          const commitRes = await firestoreRestCommit(commitWrites, serverToken);
          if (!commitRes.ok) {
            if (commitRes.conflict) {
              await tgSendText(
                tg.token,
                telegramChatId,
                `این لینک یک‌بارمصرف قبلاً هم‌زمان استفاده شده است ❌\n☎️ پشتیبانی: ${esc(storePhone)}`
              );
              return { statusCode: 200, body: { ok: true, handled: 'token_race_conflict' } };
            }
            return { statusCode: 503, body: { ok: false, error: 'link_commit_failed' } };
          }
        }

        // Notify store admin chat idempotently when customer connects to bot
        if (tg.chatId && validation.action === 'link') {
          const linkLogId = `tg-linked-${orderId}`;
          const existingLog = await firestoreRestGet(`telegramLogs/${encodeURIComponent(linkLogId)}`, serverToken);
          if (existingLog.status !== 200) {
            const adminSent = await tgSendText(
              tg.token,
              tg.chatId,
              buildAdminCustomerLinkedMessage({
                orderCode,
                customerName: String(order.customerName || ''),
                phone: String(order.phone || ''),
                total: Number(order.total || 0),
                telegramUsername,
                telegramUserId,
                orderStatus,
              })
            );
            if (adminSent.ok) {
              await createTelegramLogIdempotent(
                linkLogId,
                'customer_bot_linked',
                serverToken,
                orderId,
                adminSent.messageId ? `sent:${adminSent.messageId}` : 'sent'
              );
            }
          }
        }

        // CRITICAL GATE: NEVER send bank card while order is awaiting admin stock approval
        if (normalizedStatus === 'awaiting_admin_confirmation') {
          await tgSendText(
            tg.token,
            telegramChatId,
            buildCustomerPendingApprovalMessage({
              orderCode,
              storePhone,
            })
          );
          return { statusCode: 200, body: { ok: true, handled: 'pending_confirmation_linked', orderId } };
        }

        if (!allowsBankCardDispatch(orderStatus, paymentStatus)) {
          await tgSendText(
            tg.token,
            telegramChatId,
            buildCustomerReceiptReceivedMessage({ orderCode })
          );
          return { statusCode: 200, body: { ok: true, handled: 'receipt_already_submitted', orderId } };
        }

        // Deliver payment-request notification idempotently (records sent/failed state!)
        const delivery = await deliverCustomerPaymentRequest(
          {
            firestoreRestGet,
            createTelegramLogIdempotent,
            getBankPaymentSettings,
            getTelegramToken: () => tg.token,
            getPublicStorePhone,
          },
          {
            orderId,
            order: {
              ...order,
              orderCode,
              telegramUserId,
              telegramChatId,
            },
            bearerToken: serverToken,
          }
        );

        if (delivery.state === 'failed') {
          if (delivery.error === 'bank_settings_incomplete') {
            await tgSendText(
              tg.token,
              telegramChatId,
              `سفارش <b>${esc(orderCode)}</b> تأیید شده است، اما اطلاعات کارت بانکی فروشگاه در حال به‌روزرسانی است.\nلطفاً با پشتیبانی فروشگاه تماس بگیرید:\n☎️ ${esc(storePhone)}`
            );
            if (tg.chatId) {
              await tgSendText(
                tg.token,
                tg.chatId,
                buildAdminSystemErrorMessage({
                  context: 'تنظیمات کارت بانکی پرداخت تلگرامی',
                  orderCode,
                  detail: 'اطلاعات کارت بانکی در پنل مدیریت ← تنظیمات فروشگاه کامل نشده است.',
                })
              );
            }
            return { statusCode: 200, body: { ok: true, handled: 'bank_settings_incomplete', orderId } };
          }
          return { statusCode: 200, body: { ok: false, handled: 'payment_details_send_failed', error: delivery.error, orderId } };
        }

        if (delivery.duplicate) {
          await tgSendText(
            tg.token,
            telegramChatId,
            `سفارش <b>${esc(orderCode)}</b> قبلاً به این حساب تلگرام متصل شده و اطلاعات پرداخت برایتان ارسال شده است ✅\n\nاگر واریز را انجام داده‌اید، تصویر واضح رسید پرداخت را همینجا ارسال کنید.`
          );
          return { statusCode: 200, body: { ok: true, handled: 'payment_details_already_sent', orderId } };
        }

        return { statusCode: 200, body: { ok: true, handled: 'payment_details_sent', orderId } };
      }

      // ---------------------------------------------------------------------
      // FLOW 2: Customer Sends Receipt Image (photo or image document)
      // ---------------------------------------------------------------------
      const hasPhoto = Array.isArray(message.photo) && message.photo.length > 0;
      const hasDoc = Boolean(message.document?.file_id);

      if (hasPhoto || hasDoc) {
        // Resolve bound active order for this Telegram user
        const sessDoc = await firestoreRestGet(
          `telegramCustomerSessions/tg_${encodeURIComponent(telegramUserId)}`,
          serverToken
        );
        if (sessDoc.status !== 200 || !sessDoc.data?.orderId) {
          await tgSendText(
            tg.token,
            telegramChatId,
            `هیچ سفارش فعالی به حساب تلگرام شما متصل نیست ❌\nلطفاً ابتدا از صفحه ثبت سفارش وب‌سایت روی دکمه «ورود به ربات تلگرام» کلیک کنید و پس از تأیید سفارش، رسید را ارسال نمایید.`
          );
          return { statusCode: 200, body: { ok: true, handled: 'no_active_order_for_receipt' } };
        }

        const orderId = String(sessDoc.data.orderId);
        if (inFlightOrderLocks.has(orderId)) {
          await tgSendText(
            tg.token,
            telegramChatId,
            'در حال پردازش پیام قبلی شما هستیم. لطفاً چند ثانیه صبر کنید.'
          );
          return { statusCode: 200, body: { ok: true, handled: 'order_locked' } };
        }

        inFlightOrderLocks.add(orderId);
        try {
          const orderDoc = await firestoreRestGet(`orders/${encodeURIComponent(orderId)}`, serverToken);
          if (orderDoc.status !== 200 || !orderDoc.data) {
            await tgSendText(tg.token, telegramChatId, `سفارش مرتبط یافت نشد. ☎️ پشتیبانی: ${esc(storePhone)}`);
            return { statusCode: 200, body: { ok: true, handled: 'order_missing' } };
          }

          const order = orderDoc.data;
          const orderCode = String(order.orderCode || '');

          // Strict ownership verification
          if (String(order.telegramUserId || '') !== telegramUserId) {
            await tgSendText(tg.token, telegramChatId, 'عدم تطابق حساب تلگرام با سفارش. لطفاً با پشتیبانی تماس بگیرید.');
            return { statusCode: 200, body: { ok: true, handled: 'owner_mismatch' } };
          }

          const orderStatus = String(order.status || 'awaiting_admin_confirmation');
          const paymentStatus = String(order.paymentStatus || 'unpaid');
          if (isCancelledOrRejectedStatus(orderStatus)) {
            await tgSendText(
              tg.token,
              telegramChatId,
              `سفارش <b>${esc(orderCode)}</b> رد، لغو یا منقضی شده است و امکان ثبت رسید برای آن وجود ندارد.`
            );
            return { statusCode: 200, body: { ok: true, handled: 'receipt_for_closed_order' } };
          }
          if (isOrderReservationExpired({ status: orderStatus, reservationExpiresAt: order.reservationExpiresAt ? String(order.reservationExpiresAt) : null })) {
            await tgSendText(
              tg.token,
              telegramChatId,
              `مهلت رزرو و پرداخت سفارش <b>${esc(orderCode)}</b> به پایان رسیده است ⏳\nرسید به‌عنوان پرداخت تأیید نشد. لطفاً پیش از هر واریز جدید با پشتیبانی فروشگاه تماس بگیرید:\n☎️ ${esc(storePhone)}`
            );
            if (tg.chatId) {
              await tgSendText(
                tg.token,
                tg.chatId,
                `⚠️ <b>تلاش ارسال رسید برای سفارش منقضی‌شده</b>\nشماره سفارش: <b>${esc(orderCode)}</b>\nهیچ تغییری در وضعیت پرداخت انجام نشد (سفارش همچنان پرداخت‌نشده است).`
              ).catch(() => {});
            }
            return { statusCode: 200, body: { ok: true, handled: 'receipt_for_expired_order' } };
          }
          if (paymentStatus === 'paid') {
            await tgSendText(
              tg.token,
              telegramChatId,
              `پرداخت سفارش <b>${esc(orderCode)}</b> قبلاً تأیید شده است ✅ نیازی به ارسال مجدد رسید نیست.`
            );
            return { statusCode: 200, body: { ok: true, handled: 'receipt_for_paid_order' } };
          }
          if (!allowsReceiptUpload(orderStatus, paymentStatus)) {
            await tgSendText(
              tg.token,
              telegramChatId,
              normalizeOrderStatus(orderStatus) === 'awaiting_admin_confirmation'
                ? buildCustomerPendingApprovalMessage({ orderCode, storePhone })
                : `در حال حاضر امکان ثبت رسید برای سفارش <b>${esc(orderCode)}</b> در این مرحله وجود ندارد. لطفاً منتظر نتیجه بررسی مدیریت بمانید.`
            );
            return { statusCode: 200, body: { ok: true, handled: 'receipt_not_allowed_in_state' } };
          }

          // Determine Telegram file_id & enforce file type/size limits
          let fileId = '';
          let declaredDocMime: string | null = null;
          let declaredFileName: string | null = null;
          const strictReceiptMimes = new Set(['image/jpeg', 'image/png', 'image/webp']);
          if (hasPhoto && message.photo) {
            // Choose largest photo within 5MB limit
            const sorted = [...message.photo].sort((a, b) => (b.file_size || 0) - (a.file_size || 0));
            const fitting = sorted.find((p) => (p.file_size || 0) <= MAX_FILE_SIZE_BYTES) || sorted[sorted.length - 1];
            fileId = String(fitting?.file_id || '');
          } else if (message.document) {
            const docMime = String(message.document.mime_type || '').toLowerCase();
            declaredDocMime = docMime || null;
            declaredFileName = message.document.file_name ? String(message.document.file_name) : null;
            if (!strictReceiptMimes.has(docMime)) {
              await tgSendText(
                tg.token,
                telegramChatId,
                'فرمت فایل ارسالی مجاز نیست ❌\nلطفاً فقط تصویر رسید پرداخت را با فرمت JPG، PNG یا WebP (حداکثر ۵ مگابایت) ارسال کنید.'
              );
              return { statusCode: 200, body: { ok: true, handled: 'invalid_receipt_mime' } };
            }
            if (typeof message.document.file_size === 'number' && message.document.file_size > MAX_FILE_SIZE_BYTES) {
              await tgSendText(
                tg.token,
                telegramChatId,
                'حجم فایل ارسالی بیش از ۵ مگابایت است ❌\nلطفاً تصویر سبک‌تری از رسید پرداخت ارسال کنید.'
              );
              return { statusCode: 200, body: { ok: true, handled: 'receipt_too_large' } };
            }
            fileId = String(message.document.file_id || '');
          }

          if (!fileId) {
            await tgSendText(tg.token, telegramChatId, 'دریافت تصویر ناموفق بود. لطفاً دوباره تصویر رسید را ارسال کنید.');
            return { statusCode: 200, body: { ok: true, handled: 'missing_file_id' } };
          }

          const downloaded = await tgDownloadFile(tg.token, fileId, MAX_FILE_SIZE_BYTES);
          if (!downloaded.ok || !downloaded.buffer) {
            const tooBig = downloaded.error === 'file_too_large';
            await tgSendText(
              tg.token,
              telegramChatId,
              tooBig
                ? 'حجم تصویر بیش از ۵ مگابایت است ❌ لطفاً تصویر کم‌حجم‌تری ارسال کنید.'
                : 'دانلود تصویر رسید با خطا مواجه شد. لطفاً یک بار دیگر تصویر رسید را ارسال کنید.'
            );
            return { statusCode: 200, body: { ok: true, handled: 'receipt_download_failed' } };
          }

          // Strict file validation: magic bytes + MIME + extension + size + REAL pixel decoding + dHash
          const decoded = await validateAndDecodeReceiptImage({
            buffer: downloaded.buffer,
            declaredMime: declaredDocMime,
            fileName: declaredFileName,
          });
          if (!decoded.ok) {
            await tgSendText(tg.token, telegramChatId, `${decoded.messageFa} ❌`);
            return { statusCode: 200, body: { ok: true, handled: `invalid_receipt_${decoded.code}` } };
          }

          // Lookup historical receipt hashes & bank tx refs (read-only) for duplicate/reuse checks
          const bankSettings = await getBankPaymentSettings(serverToken);
          const historyLookup: ReceiptHistoryLookup = {
            async findBySha256(imageSha256: string, decodedPixelSha256: string): Promise<ExistingReceiptRecord[]> {
              const res = await firestoreRestListDocs('paymentReceipts', serverToken, 200, 3);
              if (!res.ok) return [];
              return res.docs
                .filter(
                  (d) =>
                    String(d.imageSha256 || '') === imageSha256 ||
                    String(d.decodedPixelSha256 || '') === decodedPixelSha256
                )
                .map((d) => ({
                  receiptId: String(d.receiptId || d.id || ''),
                  orderId: String(d.orderId || ''),
                  orderCode: String(d.orderCode || ''),
                  imageSha256: String(d.imageSha256 || ''),
                  decodedPixelSha256: String(d.decodedPixelSha256 || ''),
                  perceptualHash: String(d.perceptualHash || ''),
                  txRefHash: String(d.txRefHash || ''),
                  paymentStatus: String(d.status || ''),
                }));
            },
            async findByTxRefHash(txRefHash: string): Promise<ExistingReceiptRecord[]> {
              if (!txRefHash) return [];
              const claim = await firestoreRestGet(`paymentTransactionRefs/${encodeURIComponent(txRefHash)}`, serverToken);
              const hits: ExistingReceiptRecord[] = [];
              if (claim.status === 200 && claim.data?.orderId) {
                hits.push({
                  receiptId: `claim_${txRefHash.slice(0, 12)}`,
                  orderId: String(claim.data.orderId),
                  orderCode: String(claim.data.orderCode || ''),
                  txRefHash,
                  paymentStatus: 'paid',
                });
              }
              const res = await firestoreRestListDocs('paymentReceipts', serverToken, 200, 3);
              if (res.ok) {
                for (const d of res.docs) {
                  if (String(d.txRefHash || '') === txRefHash) {
                    hits.push({
                      receiptId: String(d.receiptId || d.id || ''),
                      orderId: String(d.orderId || ''),
                      orderCode: String(d.orderCode || ''),
                      txRefHash,
                      paymentStatus: String(d.status || ''),
                    });
                  }
                }
              }
              return hits;
            },
            async listRecentHashes(maxItems = 200): Promise<ExistingReceiptRecord[]> {
              const res = await firestoreRestListDocs('paymentReceipts', serverToken, Math.min(maxItems, 200), 2);
              if (!res.ok) return [];
              return res.docs.slice(0, maxItems).map((d) => ({
                receiptId: String(d.receiptId || d.id || ''),
                orderId: String(d.orderId || ''),
                orderCode: String(d.orderCode || ''),
                imageSha256: String(d.imageSha256 || ''),
                perceptualHash: String(d.perceptualHash || ''),
              }));
            },
          };

          // Run assistive OCR + anomaly evaluation (HARD INVARIANT: ALWAYS returns pending_verification, NEVER paid!)
          const evaluation = await evaluatePaymentProof({
            decoded,
            buffer: downloaded.buffer,
            order: {
              orderId,
              orderCode,
              totalToman: Number(order.total || 0),
              status: orderStatus,
              paymentStatus,
              createdAt: order.createdAt ? String(order.createdAt) : null,
              reservationExpiresAt: order.reservationExpiresAt ? String(order.reservationExpiresAt) : null,
            },
            storePayment: {
              cardNumber: bankSettings.cardNumber,
              cardHolder: bankSettings.cardHolder,
              bankName: bankSettings.bankName,
            },
            historyLookup,
            ocrAdapter: createGeminiReceiptOcrAdapter(),
          });

          // Upload privately to Cloudinary (authenticated delivery — zero public URL!)
          const uploaded = await uploadPrivateReceiptToCloudinary(downloaded.buffer, decoded.mimeType, orderId);
          const ext = decoded.mimeType === 'image/png' ? 'png' : decoded.mimeType === 'image/webp' ? 'webp' : 'jpg';
          const receivedAtIso = new Date().toISOString();
          const receiptId = `rcpt_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;

          // Persist admin-only paymentReceipts audit document (strictly pending_verification & bankCreditVerified: false)
          const receiptAuditDoc: Record<string, unknown> = {
            receiptId,
            orderId,
            orderCode,
            telegramUserId,
            status: PENDING_VERIFICATION_STATUS,
            riskLevel: evaluation.riskLevel,
            ocrStatus: evaluation.ocrStatus,
            imageSha256: evaluation.decoded.imageSha256,
            decodedPixelSha256: evaluation.decoded.decodedPixelSha256,
            perceptualHash: evaluation.decoded.perceptualHash,
            ...(evaluation.comparison.txRefHash ? { txRefHash: evaluation.comparison.txRefHash } : {}),
            ...(evaluation.comparison.txRefNormalized ? { txRefNormalized: evaluation.comparison.txRefNormalized } : {}),
            ...(uploaded.ok && uploaded.publicId ? { receiptPublicId: uploaded.publicId.slice(0, 200) } : {}),
            receiptTelegramFileId: fileId.slice(0, 200),
            mimeType: evaluation.decoded.mimeType,
            format: evaluation.decoded.format,
            width: evaluation.decoded.width,
            height: evaluation.decoded.height,
            bytes: evaluation.decoded.bytes,
            ...(evaluation.extracted ? {
              isReceiptLike: evaluation.extracted.isReceiptLike,
              receiptCategory: evaluation.extracted.receiptCategory,
              ...(evaluation.comparison.amountNormalizedToman != null ? { extractedAmountToman: evaluation.comparison.amountNormalizedToman } : {}),
            } : {}),
            ...(evaluation.comparison.amountMatches !== null ? { amountMatches: evaluation.comparison.amountMatches } : {}),
            ...(evaluation.comparison.destinationCardMatches !== null ? { destinationCardMatches: evaluation.comparison.destinationCardMatches } : {}),
            ...(evaluation.comparison.destinationHolderMatches !== null ? { destinationHolderMatches: evaluation.comparison.destinationHolderMatches } : {}),
            ...(evaluation.comparison.destinationBankMatches !== null ? { destinationBankMatches: evaluation.comparison.destinationBankMatches } : {}),
            ...(evaluation.comparison.dateWithinOrderWindow !== null ? { dateWithinOrderWindow: evaluation.comparison.dateWithinOrderWindow } : {}),
            orderExpired: evaluation.comparison.orderExpired,
            duplicateMatchOrderIds: evaluation.duplicateMatchOrderIds.slice(0, 20),
            reusedTxRefOrderIds: evaluation.reusedTxRefOrderIds.slice(0, 20),
            flagCodes: evaluation.flags.map((f) => f.code).slice(0, 25),
            flagMessagesFa: evaluation.flags.map((f) => f.messageFa.slice(0, 220)).slice(0, 25),
            bankCreditVerified: false,
            requiresManualVerification: true,
          };
          await firestoreRestCreate(
            `paymentReceipts/${receiptId}`,
            receiptAuditDoc,
            serverToken,
            ['createdAt', 'updatedAt']
          ).catch(() => {});

          const orderPatch: Record<string, unknown> = {
            status: 'payment_under_review',
            paymentStatus: PENDING_VERIFICATION_STATUS,
            paymentProofId: receiptId,
            paymentRiskLevel: evaluation.riskLevel,
            paymentFlagCount: Math.min(50, evaluation.flags.length),
            paymentReceiptSha256: evaluation.decoded.imageSha256,
            paymentBankCreditVerified: false,
            receiptTelegramFileId: fileId.slice(0, 200),
            receiptFormat: (uploaded.format || ext).slice(0, 16),
            receiptBytes: uploaded.bytes ?? downloaded.buffer.length,
            statusHistory: appendOrderHistory(order.statusHistory, {
              type: 'receipt_pending_verification',
              from: orderStatus,
              to: 'payment_under_review',
              by: 'مشتری (تلگرام)',
              note: `رسید در وضعیت pending_verification ثبت شد (ریسک: ${evaluation.riskLevel} | هشدارها: ${evaluation.flags.length}) — نیازمند تأیید دستی واریز بانکی`,
            }),
          };
          if (uploaded.ok && uploaded.publicId) {
            orderPatch.receiptPublicId = uploaded.publicId.slice(0, 200);
          } else if (getCloudinaryConfig().configured && tg.chatId) {
            await tgSendText(
              tg.token,
              tg.chatId,
              buildAdminSystemErrorMessage({
                context: 'ذخیره خصوصی رسید در Cloudinary',
                orderCode,
                detail: `آپلود خصوصی رسید در Cloudinary ناموفق بود (${uploaded.error || 'unknown'}). رسید از طریق فایل تلگرام حفظ شده است.`,
              })
            ).catch(() => {});
          }

          const patchRes = await firestoreRestPatch(
            `orders/${encodeURIComponent(orderId)}`,
            orderPatch,
            serverToken,
            ['receiptReceivedAt', 'updatedAt']
          );

          if (!patchRes.ok) {
            if (tg.chatId) {
              await tgSendText(
                tg.token,
                tg.chatId,
                buildAdminSystemErrorMessage({
                  context: 'ذخیره رسید در Firestore',
                  orderCode,
                  detail: `به‌روزرسانی سفارش ناموفق بود (کد ${patchRes.status}): ${patchRes.error || ''}`,
                })
              );
            }
            await tgSendText(
              tg.token,
              telegramChatId,
              `ثبت رسید با خطای موقت مواجه شد. لطفاً لحظاتی دیگر دوباره ارسال کنید یا با پشتیبانی تماس بگیرید:\n☎️ ${esc(storePhone)}`
            );
            return { statusCode: 200, body: { ok: false, error: 'receipt_order_patch_failed' } };
          }

          // Sync non-PII orderTracker status + paymentStatus (never exposes internal risk flags)
          const trackKey = order.trackKey ? String(order.trackKey) : '';
          if (trackKey) {
            await firestoreRestPatch(
              `orderTrackers/${encodeURIComponent(trackKey)}`,
              { status: 'payment_under_review', paymentStatus: PENDING_VERIFICATION_STATUS },
              serverToken,
              ['updatedAt']
            );
          }

          // Forward receipt photo + risk flags + bank-credit disclaimer to admin Telegram chat
          if (tg.chatId) {
            const topWarningMessages = evaluation.flags
              .filter((f) => f.severity !== 'info')
              .map((f) => f.messageFa);
            const adminCaption = buildAdminReceiptReceivedCaption({
              orderCode,
              customerName: String(order.customerName || ''),
              phone: String(order.phone || ''),
              total: Number(order.total || 0),
              telegramUsername,
              telegramUserId,
              receivedAt: receivedAtIso,
              riskLevel: evaluation.riskLevel,
              flagMessages: topWarningMessages,
              extractedAmountText: evaluation.comparison.amountNormalizedToman != null
                ? `${evaluation.comparison.amountNormalizedToman.toLocaleString('en-US')} تومان`
                : undefined,
              extractedRef: evaluation.comparison.txRefNormalized || undefined,
            });
            const adminPhoto = await tgSendPhotoBuffer(
              tg.token,
              tg.chatId,
              downloaded.buffer,
              `receipt_${orderCode}.${ext}`,
              decoded.mimeType,
              adminCaption,
              buildAdminReceiptReviewKeyboard(
                orderId,
                createAdminActionUrlsForOrder(orderId, 'payment')
              )
            );
            const receiptLogId = `receipt-${orderId}-${updateId}`;
            await createTelegramLogIdempotent(
              receiptLogId,
              'receipt_pending_verification',
              serverToken,
              orderId,
              adminPhoto.ok && adminPhoto.messageId ? `sent:${adminPhoto.messageId}` : 'failed'
            );
          }

          await tgSendText(
            tg.token,
            telegramChatId,
            buildCustomerReceiptReceivedMessage({ orderCode })
          );

          return {
            statusCode: 200,
            body: {
              ok: true,
              handled: PENDING_VERIFICATION_STATUS,
              paymentStatus: PENDING_VERIFICATION_STATUS,
              riskLevel: evaluation.riskLevel,
              flagCount: evaluation.flags.length,
              orderId,
              receiptId,
              cloudinaryStored: Boolean(uploaded.ok),
            },
          };
        } finally {
          inFlightOrderLocks.delete(orderId);
        }
      }

      // ---------------------------------------------------------------------
      // FLOW 3: Any other text/unsupported message from customer
      // ---------------------------------------------------------------------
      const sessDoc = await firestoreRestGet(
        `telegramCustomerSessions/tg_${encodeURIComponent(telegramUserId)}`,
        serverToken
      );
      if (sessDoc.status === 200 && sessDoc.data?.orderCode) {
        await tgSendText(
          tg.token,
          telegramChatId,
          `برای تکمیل پرداخت سفارش <b>${esc(sessDoc.data.orderCode)}</b>، لطفاً <b>تصویر رسید واریز</b> را در همین چت ارسال کنید 📸\n\n☎️ در صورت نیاز به راهنمایی با پشتیبانی تماس بگیرید: ${esc(storePhone)}`
        );
      } else {
        await tgSendText(
          tg.token,
          telegramChatId,
          `لطفاً پس از ثبت سفارش در وب‌سایت NOVA SPORT روی دکمه «دریافت اطلاعات پرداخت در تلگرام» بزنید تا اطلاعات پرداخت برایتان ارسال شود.\n\n☎️ پشتیبانی: ${esc(storePhone)}`
        );
      }
      return { statusCode: 200, body: { ok: true, handled: 'guidance_sent' } };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'unknown_webhook_error';
      if (tg.chatId) {
        await tgSendText(
          tg.token,
          tg.chatId,
          buildAdminSystemErrorMessage({
            context: 'خطای داخلی پردازش پیام تلگرام',
            detail: errMsg,
          })
        ).catch(() => {});
      }
      return { statusCode: 500, body: { ok: false, error: 'webhook_processing_error' } };
    } finally {
      inFlightWebhookUpdates.delete(updateId);
    }
  }

  function startTelegramPollingWorker(token: string): void {
    if (telegramPollingLoopPromise) return;
    const abortCtrl = new AbortController();
    telegramPollingAbort = abortCtrl;
    telegramPollingState.mode = 'polling';
    telegramPollingState.running = true;
    telegramPollingState.startedAt = new Date().toISOString();
    telegramPollingState.lastError = null;
    telegramPollingState.foreignWebhookUrl = null;

    telegramPollingLoopPromise = (async () => {
      let backoffMs = 2000;
      let nextOffset: number | undefined =
        typeof telegramPollingState.lastOffset === 'number' ? telegramPollingState.lastOffset : undefined;
      while (!abortCtrl.signal.aborted) {
        telegramPollingState.lastPollAt = new Date().toISOString();
        const res = await tgGetUpdates(token, nextOffset, 25, ['message', 'callback_query'], abortCtrl.signal);
        if (abortCtrl.signal.aborted) break;

        if (!res.ok) {
          if (res.conflict) {
            telegramPollingState.mode = 'webhook';
            telegramPollingState.running = false;
            telegramPollingState.lastError = 'webhook_active_conflict';
            break;
          }
          telegramPollingState.lastError = res.error || 'poll_failed';
          await new Promise((r) => setTimeout(r, backoffMs));
          backoffMs = Math.min(backoffMs * 2, 15000);
          continue;
        }

        backoffMs = 2000;
        telegramPollingState.lastError = null;

        for (const upd of res.updates) {
          if (abortCtrl.signal.aborted) break;
          if (typeof upd.update_id === 'number') {
            nextOffset = upd.update_id + 1;
            telegramPollingState.lastOffset = nextOffset;
          }
          try {
            await processTelegramUpdate(upd);
            telegramPollingState.processedCount += 1;
            telegramPollingState.lastUpdateAt = new Date().toISOString();
          } catch (err) {
            telegramPollingState.lastError = err instanceof Error ? err.message : 'update_process_error';
          }
        }
      }
    })()
      .catch((err) => {
        telegramPollingState.lastError = err instanceof Error ? err.message : 'polling_loop_crashed';
      })
      .finally(() => {
        telegramPollingState.running = false;
        if (telegramPollingAbort === abortCtrl) {
          telegramPollingAbort = null;
        }
        telegramPollingLoopPromise = null;
      });
  }

  async function initTelegramUpdateReceiver(): Promise<void> {
    const tg = getTelegramConfig();
    if (!tg.token) {
      telegramPollingState.mode = 'inactive';
      return;
    }

    const info = await tgGetWebhookInfo(tg.token);
    if (!info.ok) {
      // Fallback safely: try starting polling if inspect fails transiently
      telegramPollingState.lastError = info.error || 'getWebhookInfo_failed';
      startTelegramPollingWorker(tg.token);
      return;
    }

    const currentUrl = String(info.url || '').trim();
    const configuredPublic = getConfiguredPublicSiteUrl();
    const publicWebhookUrl =
      configuredPublic && !isAiStudioHostOrUrl(configuredPublic.origin)
        ? `${configuredPublic.origin}/api/telegram/webhook`
        : '';

    // 1) No webhook registered -> Polling handles buttons/messages immediately
    if (!currentUrl) {
      startTelegramPollingWorker(tg.token);
      console.log('Telegram Bot receiver started in Polling mode (getUpdates).');
      return;
    }

    // 2) Webhook points to an AI Studio ais-dev/ais-pre proxy URL -> guaranteed 302 cookie check!
    // Clear webhook with drop_pending_updates=false so queued button clicks are NOT lost, and poll!
    if (isAiStudioHostOrUrl(currentUrl)) {
      const del = await tgDeleteWebhook(tg.token, false);
      if (del.ok) {
        startTelegramPollingWorker(tg.token);
        console.log('Cleared unreachable AI Studio preview webhook and started Telegram Polling mode (getUpdates).');
      } else {
        telegramPollingState.lastError = del.error || 'delete_preview_webhook_failed';
        telegramPollingState.mode = 'foreign_webhook_conflict';
        telegramPollingState.foreignWebhookUrl = currentUrl;
      }
      return;
    }

    // 3) Webhook matches configured real non-AI-Studio public domain -> use Webhook mode
    if (publicWebhookUrl && currentUrl === publicWebhookUrl) {
      telegramPollingState.mode = 'webhook';
      telegramPollingState.running = false;
      console.log(`Telegram Bot receiver active in Webhook mode (${currentUrl}).`);
      return;
    }

    // 4) Foreign non-AI-Studio webhook: check if it looks unreachable/failing with 302/404 or healthy
    const appUrl = String(process.env.APP_URL || '').trim();
    if (!publicWebhookUrl && (!appUrl || isAiStudioHostOrUrl(appUrl))) {
      // Running in AI Studio dev/preview while an external webhook URL is set.
      // Never silently hijack a foreign external webhook without explicit admin action.
      telegramPollingState.mode = 'foreign_webhook_conflict';
      telegramPollingState.foreignWebhookUrl = currentUrl;
      console.log(`Telegram Bot skipped auto-polling because a foreign webhook is active: ${currentUrl}`);
      return;
    }

    telegramPollingState.mode = 'webhook';
  }

  let paymentSettingsReady: boolean | null = null;
  async function checkPaymentSettingsReadiness(): Promise<void> {
    const health = await runServerFirebaseHealthCheck();
    console.log(
      '[startup][firebase-auth]',
      JSON.stringify({
        envEmailSet: health.envEmailSet,
        envPasswordSet: health.envPasswordSet,
        serviceAccountSignInOk: health.serviceAccountSignInOk,
        serviceAccountSignInReason: health.serviceAccountSignInReason,
        adminDocValid: health.adminDocValid,
        adminDocExists: health.adminDocExists,
        adminDocActive: health.adminDocActive,
        adminDocRole: health.adminDocRole,
        adminDocHttpStatus: health.adminDocHttpStatus,
        adminDocReason: health.adminDocReason,
      })
    );
    const serverToken = health.serviceAccountSignInOk && health.adminDocValid
      ? await getServerInternalAdminToken()
      : '';
    if (!serverToken) {
      paymentSettingsReady = false;
      return;
    }
    const verified = await getBankPaymentSettings(serverToken);
    paymentSettingsReady = Boolean(verified.complete);
  }
  void checkPaymentSettingsReadiness().catch(() => {
    paymentSettingsReady = false;
  });

  // Public non-secret liveness probe (reports receiver mode and Firebase startup auth health only; zero secrets/emails/UIDs/tokens)
  app.get('/api/health', async (_req, res) => {
    const ageMs = serverFirebaseHealth.checkedAt
      ? Date.now() - Date.parse(serverFirebaseHealth.checkedAt)
      : Number.POSITIVE_INFINITY;
    const shouldRefresh =
      !serverFirebaseHealth.checked ||
      ((!serverFirebaseHealth.serviceAccountSignInOk || !serverFirebaseHealth.adminDocValid) &&
        ageMs > 15_000);
    if (shouldRefresh) {
      await runServerFirebaseHealthCheck().catch(() => null);
    }

    res.json({
      ok: true,
      telegramMode: telegramPollingState.mode,
      telegramPollingRunning: telegramPollingState.running,
      telegramProcessedUpdates: telegramPollingState.processedCount,
      hasTelegramLastError: Boolean(telegramPollingState.lastError),
      paymentSettingsReady,
      firebaseServiceAccountSignInOk: serverFirebaseHealth.serviceAccountSignInOk,
      firebaseServiceAccountSignInReason: serverFirebaseHealth.serviceAccountSignInReason,
      firebaseAdminDocValid: serverFirebaseHealth.adminDocValid,
      firebaseAdminDocExists: serverFirebaseHealth.adminDocExists,
      firebaseAdminDocActive: serverFirebaseHealth.adminDocActive,
      firebaseAdminDocRole: serverFirebaseHealth.adminDocRole,
      firebaseAdminDocHttpStatus: serverFirebaseHealth.adminDocHttpStatus,
      firebaseAdminDocReason: serverFirebaseHealth.adminDocReason,
      firebaseEnvEmailSet: serverFirebaseHealth.envEmailSet,
      firebaseEnvPasswordSet: serverFirebaseHealth.envPasswordSet,
      firebaseListProbe: serverFirebaseHealth.listProbe,
      firebaseHealthCheckedAt: serverFirebaseHealth.checkedAt,
    });
  });

  // 7B) Safe Webhook Inspection, Polling Activation & Registration
  app.get('/api/telegram/webhook-info', requireAdminSession, async (req, res) => {
    const tg = getTelegramConfig();
    if (!tg.token) {
      res.json({ ok: false, configured: false, error: 'telegram_secrets_missing' });
      return;
    }
    const [me, info] = await Promise.all([tgGetMe(tg.token), tgGetWebhookInfo(tg.token)]);
    const seoBase = getSeoBaseUrl(req);
    const configuredPublic = getConfiguredPublicSiteUrl();
    const expectedUrl = seoBase ? `${seoBase}/api/telegram/webhook` : '';
    const currentUrl = info.url || '';
    const matchesCurrentApp = Boolean(currentUrl && expectedUrl && currentUrl === expectedUrl);
    const hasForeignWebhook = Boolean(currentUrl && expectedUrl && currentUrl !== expectedUrl);
    const isAiStudioProxy = isAiStudioHostOrUrl(seoBase);

    res.json({
      ok: Boolean(me.ok && info.ok),
      configured: tg.configured,
      publicSiteUrlConfigured: Boolean(configuredPublic),
      publicSiteUrl: configuredPublic?.origin || null,
      isAiStudioProxy,
      polling: { ...telegramPollingState },
      bot: me.ok ? { id: me.id, username: me.username, firstName: me.firstName } : null,
      webhook: info.ok
        ? {
            url: currentUrl,
            pendingUpdateCount: info.pendingUpdateCount ?? 0,
            lastErrorDate: info.lastErrorDate ?? null,
            lastErrorMessage: info.lastErrorMessage ?? null,
            maxConnections: info.maxConnections ?? null,
          }
        : null,
      expectedUrl,
      matchesCurrentApp,
      matchesExpected: matchesCurrentApp,
      hasForeignWebhook,
      error: !me.ok ? me.error : !info.ok ? info.error : null,
    });
  });

  app.post('/api/telegram/polling-enable', requireCsrfProtection, requireAdminSession, async (req, res) => {
    const tg = getTelegramConfig();
    if (!tg.token) {
      res.status(503).json({
        ok: false,
        error: 'telegram_secrets_missing',
        message: 'توکن ربات تلگرام (TELEGRAM_BOT_TOKEN) روی سرور تنظیم نشده است.',
      });
      return;
    }

    const currentInfo = await tgGetWebhookInfo(tg.token);
    const existingUrl = currentInfo.ok ? String(currentInfo.url || '').trim() : '';
    const force = req.body?.force === true;
    if (existingUrl && !isAiStudioHostOrUrl(existingUrl) && !force) {
      res.status(409).json({
        ok: false,
        error: 'webhook_already_exists',
        existingUrl,
        message:
          'یک Webhook روی آدرس خارجی ثبت شده است. برای جایگزینی آن با حالت دریافت خودکار (Polling) تأیید صریح لازم است.',
      });
      return;
    }

    if (existingUrl) {
      const del = await tgDeleteWebhook(tg.token, false);
      if (!del.ok) {
        res.status(502).json({
          ok: false,
          error: del.error || 'delete_webhook_failed',
          message: `حذف Webhook قبلی ناموفق بود: ${del.error || ''}`,
        });
        return;
      }
    }

    stopTelegramPollingLoop();
    startTelegramPollingWorker(tg.token);
    res.json({
      ok: true,
      mode: 'polling',
      message: 'حالت دریافت خودکار دکمه‌ها و پیام‌ها (Polling) فعال شد.',
    });
  });

  app.post('/api/telegram/webhook-register', requireCsrfProtection, requireAdminSession, async (req, res) => {
    const tg = getTelegramConfig();
    if (!tg.token) {
      res.status(503).json({
        ok: false,
        error: 'telegram_secrets_missing',
        message: 'توکن ربات تلگرام (TELEGRAM_BOT_TOKEN) روی سرور تنظیم نشده است.',
      });
      return;
    }

    const explicitUrl = String(req.body?.webhookUrl || '').trim();
    const seoBase = getSeoBaseUrl(req);
    const targetUrl = explicitUrl || (seoBase ? `${seoBase}/api/telegram/webhook` : '');
    if (!targetUrl || !/^https:\/\/[^/]+\/api\/telegram\/webhook$/.test(targetUrl)) {
      res.status(400).json({
        ok: false,
        error: 'invalid_webhook_url',
        message: 'آدرس Webhook باید HTTPS معتبر و منتهی به /api/telegram/webhook باشد.',
      });
      return;
    }

    if (isAiStudioHostOrUrl(targetUrl)) {
      res.status(400).json({
        ok: false,
        error: 'preview_url_blocks_webhook',
        message:
          'دامنه پیش‌نمایش AI Studio درخواست‌های خارجی تلگرام را با صفحه بررسی مرورگر مسدود می‌کند؛ بنابراین حالت Polling خودکار برای این محیط فعال شده است و برای ثبت Webhook باید دامنه عمومی اصلی (PUBLIC_SITE_URL) تنظیم شود.',
      });
      return;
    }

    const currentInfo = await tgGetWebhookInfo(tg.token);
    if (!currentInfo.ok) {
      res.status(502).json({
        ok: false,
        error: currentInfo.error || 'webhook_inspect_failed',
        message: 'بررسی وضعیت فعلی Webhook تلگرام ناموفق بود.',
      });
      return;
    }

    const existingUrl = currentInfo.url || '';
    const force = req.body?.force === true;
    if (existingUrl && existingUrl !== targetUrl && !force) {
      res.status(409).json({
        ok: false,
        error: 'webhook_already_exists',
        existingUrl,
        targetUrl,
        message:
          'یک Webhook فعال روی آدرس دیگری برای این ربات ثبت شده است. برای جلوگیری از اختلال در سرویس قبلی، بازنویسی خودکار انجام نشد.',
      });
      return;
    }

    stopTelegramPollingLoop();
    const secretToken = getTelegramWebhookSecret();
    const setRes = await tgSetWebhook(tg.token, targetUrl, secretToken);
    if (!setRes.ok) {
      res.status(502).json({
        ok: false,
        error: setRes.error || 'set_webhook_failed',
        message: `ثبت Webhook در تلگرام ناموفق بود: ${setRes.error || ''}`,
      });
      return;
    }

    telegramPollingState.mode = 'webhook';
    telegramPollingState.running = false;
    telegramPollingState.foreignWebhookUrl = null;
    telegramPollingState.lastError = null;

    const me = await tgGetMe(tg.token);
    res.json({
      ok: true,
      botUsername: me.ok ? me.username || null : null,
      webhookUrl: targetUrl,
      description: setRes.description || 'Webhook registered',
    });
  });

  // 7C) Real Telegram Bot Webhook (Secret-Token Verified, Update-ID Deduplicated, Hardened)
  app.post('/api/telegram/webhook', async (req, res) => {
    const tg = getTelegramConfig();
    if (!tg.token) {
      res.status(503).json({ ok: false, error: 'telegram_not_configured' });
      return;
    }

    const expectedSecret = getTelegramWebhookSecret();
    const providedSecret = String(req.headers['x-telegram-bot-api-secret-token'] || '').trim();
    if (!expectedSecret || !providedSecret || !timingSafeCompareStrings(providedSecret, expectedSecret)) {
      res.status(403).json({ ok: false, error: 'invalid_webhook_secret' });
      return;
    }

    const result = await processTelegramUpdate((req.body || {}) as TelegramUpdate);
    res.status(result.statusCode).json(result.body);
  });

  // 7D) Admin Payment Approval (Atomic validation, 24h SLA deadline start, Customer + Admin Telegram notify)
  app.post('/api/admin/payments/:orderId/approve', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const orderId = String(req.params.orderId || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, error: 'invalid_order_id', message: 'شناسه سفارش معتبر نیست.' });
      return;
    }

    const authRes = await ensureFreshVerifiedAdminToken(req.adminSession);
    if (!authRes.ok) {
      res.status(503).json({
        ok: false,
        error: 'firestore_admin_not_ready',
        message: 'اتصال مدیریت به Firestore آماده نیست.',
      });
      return;
    }

    const result = await executeApprovePaymentRequest(workflowDeps, {
      orderId,
      paymentRef: String(req.body?.paymentRef || ''),
      adminNote: String(req.body?.adminNote ?? req.body?.note ?? ''),
      adminUid: authRes.uid,
      verificationMethod: String(req.body?.verificationMethod || ''),
      bankCreditVerified: req.body?.bankCreditVerified === true,
      actorLabel: 'مدیر فروشگاه',
      serverToken: authRes.token,
      allowDuplicateSuccess: false,
    });

    if (!result.ok) {
      res.status(result.httpStatus).json({ ok: false, error: result.error, message: result.message });
      return;
    }

    res.json({
      ok: true,
      orderId: result.orderId,
      orderCode: result.orderCode,
      paymentStatus: result.paymentStatus,
      status: result.status,
      paidAt: result.paidAt,
      shippingDeadlineAt: result.shippingDeadlineAt,
      verificationMethod: result.verificationMethod,
      paymentVerifiedByUid: result.paymentVerifiedByUid,
      customerLinked: result.customerLinked,
      customerNotified: result.customerNotified,
      customerMessageId: result.customerMessageId ?? null,
      customerError: result.customerError ?? null,
      adminNotified: result.adminNotified,
      adminMessageId: result.adminMessageId ?? null,
    });
  });

  // 7E) Admin Receipt Rejection (Updates Firestore + notifies customer & admin chat)
  app.post('/api/admin/payments/:orderId/reject', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const orderId = String(req.params.orderId || '').trim();
    const reason = String(req.body?.reason || '').trim().slice(0, 500);
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, error: 'invalid_order_id', message: 'شناسه سفارش معتبر نیست.' });
      return;
    }
    if (reason.length < 3) {
      res.status(400).json({
        ok: false,
        error: 'reason_required',
        message: 'لطفاً دلیل رد رسید را برای اطلاع مشتری وارد کنید (حداقل ۳ کاراکتر).',
      });
      return;
    }

    const adminToken = req.adminSession ? await getValidAdminFirebaseToken(req.adminSession) : '';
    if (!adminToken) {
      res.status(503).json({ ok: false, error: 'firestore_admin_not_ready', message: 'اتصال مدیریت به Firestore آماده نیست.' });
      return;
    }

    const result = await executeRejectPaymentRequest(workflowDeps, {
      orderId,
      reason,
      actorLabel: 'مدیر فروشگاه',
      serverToken: adminToken,
      allowDuplicateSuccess: false,
    });

    if (!result.ok) {
      res.status(result.httpStatus).json({ ok: false, error: result.error, message: result.message });
      return;
    }

    res.json({
      ok: true,
      orderId: result.orderId,
      orderCode: result.orderCode,
      status: result.status,
      paymentStatus: result.paymentStatus,
      customerLinked: result.customerLinked,
      customerNotified: result.customerNotified,
      customerMessageId: result.customerMessageId ?? null,
      adminNotified: result.adminNotified,
    });
  });

  // 7F) Real Carrier Handoff & Tracking Notification (Post / Tipax — NEVER automatic after 24h!)
  app.post('/api/admin/orders/:orderId/ship', requireCsrfProtection, requireAdminSession, async (req: AuthedRequest, res) => {
    const orderId = String(req.params.orderId || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(orderId)) {
      res.status(400).json({ ok: false, error: 'invalid_order_id', message: 'شناسه سفارش معتبر نیست.' });
      return;
    }

    const rawCarrier = String(req.body?.carrier || '').trim().toLowerCase();
    const carrierKey =
      rawCarrier === 'tipax' || rawCarrier.includes('تیپاکس')
        ? 'tipax'
        : rawCarrier === 'post' || rawCarrier.includes('پست')
          ? 'post'
          : '';
    if (!carrierKey) {
      res.status(400).json({
        ok: false,
        error: 'invalid_carrier',
        message: 'شرکت حمل باید «پست» یا «تیپاکس» انتخاب شود.',
      });
      return;
    }

    const trackingCode = toAsciiDigits(String(req.body?.trackingCode || '')).trim();
    if (!trackingCode || trackingCode.length < 6 || trackingCode.length > 64 || !/^[a-zA-Z0-9\- ]+$/.test(trackingCode)) {
      res.status(400).json({
        ok: false,
        error: 'invalid_tracking_code',
        message: 'کد رهگیری معتبر وارد کنید (حداقل ۶ کاراکتر شامل اعداد یا حروف انگلیسی).',
      });
      return;
    }

    const adminToken = req.adminSession ? await getValidAdminFirebaseToken(req.adminSession) : '';
    if (!adminToken) {
      res.status(503).json({ ok: false, error: 'firestore_admin_not_ready', message: 'اتصال مدیریت به Firestore آماده نیست.' });
      return;
    }

    if (inFlightOrderLocks.has(orderId)) {
      res.status(409).json({ ok: false, error: 'order_busy', message: 'عملیات دیگری روی این سفارش در حال انجام است.' });
      return;
    }

    inFlightOrderLocks.add(orderId);
    try {
      const { status: ordStatus, data: order } = await firestoreRestGet(
        `orders/${encodeURIComponent(orderId)}`,
        adminToken
      );
      if (ordStatus !== 200 || !order) {
        res.status(404).json({ ok: false, error: 'order_not_found', message: 'سفارش یافت نشد.' });
        return;
      }

      const curStatus = String(order.status || 'awaiting_admin_confirmation');
      const curPaymentStatus = String(order.paymentStatus || 'unpaid');
      if (isCancelledOrRejectedStatus(curStatus)) {
        res.status(409).json({ ok: false, error: 'order_closed', message: 'سفارش رد، لغو یا منقضی‌شده قابل ارسال نیست.' });
        return;
      }
      if (curPaymentStatus !== 'paid') {
        res.status(409).json({
          ok: false,
          error: 'order_not_paid',
          message: 'تا زمانی که پرداخت سفارش تأیید نشود، امکان ثبت تحویل به شرکت حمل وجود ندارد.',
        });
        return;
      }

      const carrierLabel = SHIPPING_FA[carrierKey];
      const trackingUrl = resolveCarrierTrackingUrl(carrierKey);
      const now = new Date();
      const handedAtIso = now.toISOString();

      const patchRes = await firestoreRestPatch(
        `orders/${encodeURIComponent(orderId)}`,
        {
          status: 'handed_to_carrier',
          carrier: carrierLabel,
          trackingCode,
          handedToCarrierAt: fsTimestamp(now),
          statusHistory: appendOrderHistory(order.statusHistory, {
            type: 'shipping',
            from: curStatus,
            to: 'handed_to_carrier',
            by: 'مدیر فروشگاه',
            note: `تحویل به ${carrierLabel} با کد رهگیری ${trackingCode}`,
          }),
        },
        adminToken,
        ['updatedAt']
      );

      if (!patchRes.ok) {
        res.status(502).json({
          ok: false,
          error: 'order_ship_update_failed',
          message: `ثبت تحویل به شرکت حمل در Firestore ناموفق بود (کد ${patchRes.status}).`,
        });
        return;
      }

      const trackKey = order.trackKey ? String(order.trackKey) : '';
      if (trackKey) {
        await firestoreRestPatch(
          `orderTrackers/${encodeURIComponent(trackKey)}`,
          {
            status: 'handed_to_carrier',
            carrier: carrierLabel,
            trackingCode,
            handedToCarrierAt: fsTimestamp(now),
          },
          adminToken,
          ['updatedAt']
        );
      }

      const tg = getTelegramConfig();
      const orderCode = String(order.orderCode || '');
      let customerNotified = false;
      let customerMessageId: number | null = null;
      let customerError: string | null = null;
      let adminNotified = false;
      let adminMessageId: number | null = null;

      // 1) Send exact Section 8 shipped + tracking message to customer (idempotent per order+trackingCode)
      const customerChatId = order.telegramChatId ? String(order.telegramChatId) : '';
      const trackHash = crypto.createHash('sha256').update(`${orderId}|${trackingCode}`).digest('hex').slice(0, 12);
      if (tg.token && customerChatId) {
        const custEventId = `cust-shipped-${orderId}-${trackHash}`;
        const existing = await firestoreRestGet(`telegramLogs/${encodeURIComponent(custEventId)}`, adminToken);
        if (existing.status === 200) {
          customerNotified = true;
        } else {
          const sent = await tgSendText(
            tg.token,
            customerChatId,
            buildCustomerShippedMessage({
              orderCode,
              carrier: carrierKey,
              trackingCode,
              trackingUrl,
            })
          );
          if (sent.ok) {
            customerNotified = true;
            customerMessageId = sent.messageId ?? null;
            await createTelegramLogIdempotent(
              custEventId,
              'customer_order_shipped',
              adminToken,
              orderId,
              sent.messageId ? `sent:${sent.messageId}` : 'sent'
            );
          } else {
            customerError = sent.error || 'customer_ship_notify_failed';
          }
        }
      }

      // 2) Notify store admin chat
      if (tg.configured) {
        const adminEventId = `order_shipped-${orderId}-${trackHash}`;
        const existing = await firestoreRestGet(`telegramLogs/${encodeURIComponent(adminEventId)}`, adminToken);
        if (existing.status === 200) {
          adminNotified = true;
        } else {
          const { caption, extra, imageUrls } = buildCaption({
            type: 'order_shipped',
            orderId,
            orderCode,
            carrier: carrierLabel,
            trackingCode,
            handedToCarrierAt: handedAtIso,
            customer: { name: String(order.customerName || '') },
          });
          const sent = await sendTelegram({
            token: tg.token,
            chatId: tg.chatId,
            caption,
            extra,
            imageUrls,
          });
          if (sent.ok) {
            adminNotified = true;
            adminMessageId = sent.messageId ?? null;
            await createTelegramLogIdempotent(
              adminEventId,
              'order_shipped',
              adminToken,
              orderId,
              sent.messageId ? `sent:${sent.messageId}` : 'sent'
            );
          }
        }
      }

      res.json({
        ok: true,
        orderId,
        orderCode,
        status: 'handed_to_carrier',
        carrier: carrierLabel,
        trackingCode,
        trackingUrl,
        handedToCarrierAt: handedAtIso,
        customerLinked: Boolean(customerChatId),
        customerNotified,
        customerMessageId,
        customerError,
        adminNotified,
        adminMessageId,
      });
    } finally {
      inFlightOrderLocks.delete(orderId);
    }
  });

  // 7G) Manual Admin Trigger for Server-Side 20h / 24h SLA Monitor
  app.post('/api/admin/sla/check', requireCsrfProtection, requireAdminSession, async (_req, res) => {
    const result = await runSlaMonitorSweep();
    res.json(result);
  });

  // ---------------------------------------------------------------------------
  // 8) SEO, Sitemap, Robots & Torobbot Server-Side Product HTML Enrichment
  // ---------------------------------------------------------------------------
  const escAttr = (v: unknown): string =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const escXml = (v: unknown): string =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');

  const toSafeJsonLd = (obj: unknown): string =>
    JSON.stringify(obj)
      .replace(/</g, '\\u003c')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');

  app.get('/robots.txt', (req, res) => {
    const origin = getSeoBaseUrl(req);
    const body = [
      'User-agent: *',
      'Allow: /',
      'Disallow: /admin',
      'Disallow: /login',
      'Disallow: /wishlist',
      'Disallow: /track',
      'Disallow: /register',
      'Disallow: /forgot-password',
      'Disallow: /reset-password',
      'Disallow: /mfa',
      'Disallow: /api/',
      'Disallow: /google.firestore.v1.Firestore/',
      'Disallow: /v1/',
      '',
      `Sitemap: ${origin}/sitemap.xml`,
      '',
    ].join('\n');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(body);
  });

  app.get('/sitemap.xml', async (req, res) => {
    const origin = getSeoBaseUrl(req);
    const [prodRes, catRes] = await Promise.all([
      firestoreRestQuery('products', [{ field: 'active', op: 'EQUAL', value: true }], '', 200),
      firestoreRestQuery('categories', [{ field: 'active', op: 'EQUAL', value: true }], '', 100),
    ]);

    const entries: Array<{ loc: string; lastmod?: string; changefreq: string; priority: string }> = [
      { loc: `${origin}/`, changefreq: 'daily', priority: '1.0' },
      { loc: `${origin}/products`, changefreq: 'daily', priority: '0.9' },
      { loc: `${origin}/about`, changefreq: 'monthly', priority: '0.6' },
      { loc: `${origin}/contact`, changefreq: 'monthly', priority: '0.6' },
      { loc: `${origin}/policies`, changefreq: 'monthly', priority: '0.6' },
      { loc: `${origin}/privacy`, changefreq: 'monthly', priority: '0.5' },
    ];

    if (catRes.ok) {
      for (const c of catRes.docs) {
        if (c.deleted === true) continue;
        const slug = String(c.slug || c.id || '').trim();
        if (!slug) continue;
        entries.push({
          loc: `${origin}/products?category=${encodeURIComponent(slug)}`,
          changefreq: 'daily',
          priority: '0.8',
        });
      }
    }

    if (prodRes.ok) {
      for (const p of prodRes.docs) {
        if (p.deleted === true) continue;
        const pid = String(p.id || '').trim();
        if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(pid)) continue;
        const updatedRaw = String(p.updatedAt || p.createdAt || '');
        const parsedMs = Date.parse(updatedRaw);
        entries.push({
          loc: `${origin}/product/${encodeURIComponent(pid)}`,
          lastmod: Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : undefined,
          changefreq: 'daily',
          priority: '0.9',
        });
      }
    }

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...entries.map((item) => {
        const lines = ['  <url>', `    <loc>${escXml(item.loc)}</loc>`];
        if (item.lastmod) lines.push(`    <lastmod>${escXml(item.lastmod)}</lastmod>`);
        lines.push(`    <changefreq>${item.changefreq}</changefreq>`, `    <priority>${item.priority}</priority>`, '  </url>');
        return lines.join('\n');
      }),
      '</urlset>',
      '',
    ].join('\n');

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(xml);
  });

  const STATIC_ROUTE_META: Record<
    string,
    { title: string; description: string; noindex?: boolean; h1?: string }
  > = {
    '/': {
      title: 'NOVA SPORT — سرعت، قدرت، دقت',
      description:
        'فروشگاه اینترنتی پوشاک ورزشی تخصصی NOVA SPORT — پیشنهاد هوشمند سایز بر اساس ابعاد بدن، ارسال سریع به سراسر ایران و خرید مستقیم.',
      h1: 'NOVA SPORT — پوشاک ورزشی تخصصی و سیستم پیشنهاد هوشمند سایز',
    },
    '/products': {
      title: 'کاتالوگ محصولات — NOVA SPORT',
      description: 'مشاهده و فیلتر جدیدترین پوشاک ورزشی تخصصی NOVA SPORT همراه با موجودی واقعی و راهنمای سایز.',
      h1: 'کاتالوگ محصولات ورزشی NOVA SPORT',
    },
    '/about': {
      title: 'درباره NOVA SPORT',
      description: 'آشنایی با فروشگاه پوشاک ورزشی NOVA SPORT در مشهد، فرآیند تأیید موجودی و پرداخت، و انتخاب سایز دقیق.',
      h1: 'درباره فروشگاه NOVA SPORT',
    },
    '/contact': {
      title: 'تماس با ما و پشتیبانی — NOVA SPORT',
      description: 'نشانی حضوری مشهد (خیابان سیدرضی)، ساعات کاری، تلفن 09155834117، اینستاگرام و کانال رسمی تلگرام NOVA SPORT.',
      h1: 'تماس با ما و پشتیبانی NOVA SPORT',
    },
    '/policies': {
      title: 'قوانین خرید، پرداخت، ارسال و مرجوعی — NOVA SPORT',
      description: 'شرایط ثبت سفارش، پرداخت کارت‌به‌کارت با تأیید مدیر، ارسال با پست و تیپاکس، حق انصراف قانونی ۷ روزه و مرجوعی در NOVA SPORT.',
      h1: 'قوانین خرید، پرداخت، ارسال و مرجوعی NOVA SPORT',
    },
    '/privacy': {
      title: 'حریم خصوصی — NOVA SPORT',
      description: 'سیاست حفظ حریم خصوصی و نحوه حفاظت از اطلاعات مشتریان در فروشگاه NOVA SPORT.',
      h1: 'حریم خصوصی مشتریان NOVA SPORT',
    },
    '/track': {
      title: 'پیگیری سفارش — NOVA SPORT',
      description: 'پیگیری وضعیت سفارش با کد سفارش و شماره تماس.',
      noindex: true,
    },
    '/wishlist': {
      title: 'علاقه‌مندی‌ها — NOVA SPORT',
      description: 'فهرست محصولات علاقه‌مندی شما در NOVA SPORT.',
      noindex: true,
    },
    '/admin': {
      title: 'پنل مدیریت — NOVA SPORT',
      description: 'پنل مدیریت فروشگاه NOVA SPORT.',
      noindex: true,
    },
    '/login': {
      title: 'ورود مدیر فروشگاه — NOVA SPORT',
      description: 'ورود به پنل مدیریت فروشگاه NOVA SPORT.',
      noindex: true,
    },
    '/register': {
      title: 'ورود مدیر فروشگاه — NOVA SPORT',
      description: 'ورود به پنل مدیریت فروشگاه NOVA SPORT.',
      noindex: true,
    },
    '/forgot-password': {
      title: 'ورود مدیر فروشگاه — NOVA SPORT',
      description: 'ورود به پنل مدیریت فروشگاه NOVA SPORT.',
      noindex: true,
    },
    '/reset-password': {
      title: 'ورود مدیر فروشگاه — NOVA SPORT',
      description: 'ورود به پنل مدیریت فروشگاه NOVA SPORT.',
      noindex: true,
    },
    '/mfa': {
      title: 'ورود مدیر فروشگاه — NOVA SPORT',
      description: 'ورود به پنل مدیریت فروشگاه NOVA SPORT.',
      noindex: true,
    },
  };

  function injectSeoIntoHtml(
    template: string,
    opts: {
      title: string;
      description: string;
      canonicalUrl: string;
      robots: string;
      ogType?: string;
      ogImage?: string;
      extraHeadTags?: string[];
      rootFallbackHtml?: string;
    }
  ): string {
    let html = template
      .replace(/<title>[\s\S]*?<\/title>/i, '')
      .replace(/<meta[^>]+name=["']description["'][^>]*>\s*/gi, '')
      .replace(/<meta[^>]+name=["']robots["'][^>]*>\s*/gi, '')
      .replace(/<meta[^>]+property=["']og:(?:title|description|type|url|image)["'][^>]*>\s*/gi, '')
      .replace(/<meta[^>]+name=["']twitter:(?:card|title|description|image)["'][^>]*>\s*/gi, '')
      .replace(/<link[^>]+rel=["']canonical["'][^>]*>\s*/gi, '');

    const headAdditions = [
      `<title>${escAttr(opts.title)}</title>`,
      `<meta name="description" content="${escAttr(opts.description)}" />`,
      `<meta name="robots" content="${escAttr(opts.robots)}" />`,
      `<link rel="canonical" href="${escAttr(opts.canonicalUrl)}" />`,
      `<meta property="og:type" content="${escAttr(opts.ogType || 'website')}" />`,
      `<meta property="og:title" content="${escAttr(opts.title)}" />`,
      `<meta property="og:description" content="${escAttr(opts.description)}" />`,
      `<meta property="og:url" content="${escAttr(opts.canonicalUrl)}" />`,
      `<meta name="twitter:card" content="${opts.ogImage && /^https?:\/\//i.test(opts.ogImage) ? 'summary_large_image' : 'summary'}" />`,
      `<meta name="twitter:title" content="${escAttr(opts.title)}" />`,
      `<meta name="twitter:description" content="${escAttr(opts.description)}" />`,
    ];
    if (opts.ogImage && /^https?:\/\//i.test(opts.ogImage)) {
      headAdditions.push(
        `<meta property="og:image" content="${escAttr(opts.ogImage)}" />`,
        `<meta name="twitter:image" content="${escAttr(opts.ogImage)}" />`
      );
    }
    if (opts.extraHeadTags?.length) {
      headAdditions.push(...opts.extraHeadTags);
    }

    html = html.replace('</head>', `    ${headAdditions.join('\n    ')}\n  </head>`);

    if (opts.rootFallbackHtml) {
      html = html.replace(
        /<div id="root"><\/div>/i,
        `<div id="root">${opts.rootFallbackHtml}</div>`
      );
    }
    return html;
  }

  async function resolvePublicProductForSeo(productId: string): Promise<Record<string, unknown> | null> {
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(productId)) return null;
    const prodRes = await firestoreRestGet(`products/${encodeURIComponent(productId)}`);
    if (prodRes.status !== 200 || !prodRes.data) return null;
    const prod = prodRes.data;
    if (prod.active !== true || prod.deleted === true) return null;

    const varRes = await firestoreRestQuery(
      'variants',
      [{ field: 'active', op: 'EQUAL', value: true }],
      '',
      150,
      `products/${encodeURIComponent(productId)}`
    );
    const liveVariants = varRes.ok ? varRes.docs : [];
    const fallbackVariants = Array.isArray(prod.variants)
      ? (prod.variants as Array<Record<string, unknown>>).filter((v) => v?.active !== false)
      : [];
    const variants = liveVariants.length > 0 ? liveVariants : fallbackVariants;

    const totalStock =
      variants.length > 0
        ? variants.reduce((sum, v) => sum + Math.max(0, Math.floor(Number(v.stock || 0))), 0)
        : Math.max(0, Math.floor(Number(prod.stock || 0)));

    return {
      ...prod,
      id: productId,
      resolvedVariants: variants,
      resolvedTotalStock: totalStock,
    };
  }

  async function renderDynamicSpaHtml(
    template: string,
    req: express.Request
  ): Promise<{ status: number; html: string }> {
    const cleanPath = req.path.length > 1 ? req.path.replace(/\/+$/, '') : '/';
    const origin = getSeoBaseUrl(req);

    // 1) Dynamic Product Detail Route (/product/:id)
    const prodMatch = cleanPath.match(/^\/product\/([^/]+)$/);
    if (prodMatch) {
      let decodedId = '';
      try {
        decodedId = decodeURIComponent(prodMatch[1]);
      } catch {
        decodedId = '';
      }
      const product = decodedId ? await resolvePublicProductForSeo(decodedId) : null;
      const canonicalUrl = `${origin}/product/${encodeURIComponent(decodedId || prodMatch[1])}`;

      if (!product) {
        const html = injectSeoIntoHtml(template, {
          title: 'محصول یافت نشد (404) — NOVA SPORT',
          description: 'این محصول در فروشگاه NOVA SPORT موجود نیست یا غیرفعال شده است.',
          canonicalUrl,
          robots: 'noindex,nofollow',
          rootFallbackHtml:
            '<main dir="rtl"><h1>محصول یافت نشد</h1><p>این محصول موجود نیست یا حذف شده است.</p></main>',
        });
        return { status: 404, html };
      }

      const name = String(product.name || 'محصول ورزشی');
      const code = String(product.code || product.id || '');
      const regularPrice = Math.max(0, Math.round(Number(product.price || 0)));
      const saleRaw = Math.round(Number(product.salePrice ?? product.sale_price ?? 0));
      const hasSale = saleRaw > 0 && regularPrice > 0 && saleRaw < regularPrice;
      const finalPrice = hasSale ? saleRaw : regularPrice;
      const totalStock = Math.max(0, Math.round(Number(product.resolvedTotalStock || 0)));
      const inStock = finalPrice > 0 && totalStock > 0;
      const images = (Array.isArray(product.images) ? product.images : [])
        .map(String)
        .filter((u) => /^https?:\/\//i.test(u));
      const shortDesc = String(product.shortDescription || product.description || name).slice(0, 160);
      const fullDesc = String(product.description || product.shortDescription || name).slice(0, 1000);
      const sizes = Array.isArray(product.sizes) ? product.sizes.map(String).filter(Boolean) : [];
      const colors = Array.isArray(product.colors) ? product.colors.map(String).filter(Boolean) : [];
      const category = String(product.categoryId || product.category || '').trim();

      const productSchema = {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name,
        sku: code || String(product.id),
        ...(images.length ? { image: images } : {}),
        description: fullDesc,
        brand: { '@type': 'Brand', name: 'NOVA SPORT' },
        ...(category ? { category } : {}),
        offers: {
          '@type': 'Offer',
          url: canonicalUrl,
          priceCurrency: 'IRT',
          price: String(finalPrice),
          availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
          itemCondition: 'https://schema.org/NewCondition',
        },
      };

      const extraHeadTags = [
        `<meta property="product:availability" content="${inStock ? 'instock' : 'oos'}" />`,
        ...(finalPrice > 0
          ? [
              `<meta property="product:price:amount" content="${finalPrice}" />`,
              `<meta property="product:price:currency" content="IRT" />`,
            ]
          : []),
        `<script type="application/ld+json" data-nova-ssr-schema="true">${toSafeJsonLd(productSchema)}</script>`,
      ];

      const priceDisplay =
        finalPrice > 0 ? `${finalPrice.toLocaleString('en-US')} تومان` : 'نامشخص';
      const oldPriceDisplay = hasSale ? `<del>${regularPrice.toLocaleString('en-US')} تومان</del>` : '';
      const fallbackParts = [
        '<main dir="rtl" data-ssr-product="true" itemscope itemtype="https://schema.org/Product">',
        `<h1 class="product_title" itemprop="name">${escAttr(name)}</h1>`,
        code ? `<p>کد محصول (SKU): <span itemprop="sku">${escAttr(code)}</span></p>` : '',
        category ? `<p>دسته‌بندی: ${escAttr(category)}</p>` : '',
        `<div class="price" data-price-toman="${finalPrice}"><span>${escAttr(priceDisplay)}</span> ${oldPriceDisplay}</div>`,
        `<p class="availability">${inStock ? `موجود (${totalStock} عدد)` : 'ناموجود'}</p>`,
        sizes.length ? `<p>سایزها: ${escAttr(sizes.join('، '))}</p>` : '<p>سایز: تک‌سایز</p>',
        colors.length ? `<p>رنگ‌ها: ${escAttr(colors.join('، '))}</p>` : '',
        shortDesc ? `<p itemprop="description">${escAttr(shortDesc)}</p>` : '',
        images[0] ? `<img src="${escAttr(images[0])}" alt="${escAttr(name)}" itemprop="image" />` : '',
        '</main>',
      ].filter(Boolean);

      const html = injectSeoIntoHtml(template, {
        title: `${name}${code ? ` | ${code}` : ''} — NOVA SPORT`,
        description: shortDesc,
        canonicalUrl,
        robots: 'index,follow',
        ogType: 'product',
        ogImage: images[0],
        extraHeadTags,
        rootFallbackHtml: fallbackParts.join('\n'),
      });
      return { status: 200, html };
    }

    // 2) Static Known Public / Private SPA Routes
    const staticMeta = STATIC_ROUTE_META[cleanPath];
    if (staticMeta) {
      const canonicalUrl = `${origin}${cleanPath}`;
      const extraHeadTags: string[] = [];
      const rootFallbackHtml = staticMeta.h1
        ? `<main dir="rtl"><h1>${escAttr(staticMeta.h1)}</h1><p>${escAttr(staticMeta.description)}</p></main>`
        : undefined;
      const html = injectSeoIntoHtml(template, {
        title: staticMeta.title,
        description: staticMeta.description,
        canonicalUrl,
        robots: staticMeta.noindex ? 'noindex,nofollow' : 'index,follow',
        extraHeadTags,
        rootFallbackHtml,
      });
      return { status: 200, html };
    }

    // 3) Unknown non-asset route -> HTTP 404 + noindex
    const html = injectSeoIntoHtml(template, {
      title: 'صفحه مورد نظر پیدا نشد (404) — NOVA SPORT',
      description: 'این نشانی در فروشگاه NOVA SPORT وجود ندارد.',
      canonicalUrl: `${origin}${cleanPath}`,
      robots: 'noindex,nofollow',
      rootFallbackHtml:
        '<main dir="rtl"><h1>404 — صفحه مورد نظر پیدا نشد</h1><p>این صفحه در فروشگاه NOVA SPORT وجود ندارد.</p></main>',
    });
    return { status: 404, html };
  }

  function isHtmlPageCandidate(req: express.Request): boolean {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const p = req.path;
    if (
      p === '/robots.txt' ||
      p === '/sitemap.xml' ||
      p.startsWith('/api/') ||
      p.startsWith('/v1/') ||
      p.startsWith('/google.firestore.v1.Firestore/') ||
      p.startsWith('/@') ||
      p.startsWith('/src/') ||
      p.startsWith('/node_modules/') ||
      p.startsWith('/assets/')
    ) {
      return false;
    }
    if (/\.[a-z0-9]{1,8}$/i.test(p)) return false;
    const accept = String(req.headers.accept || '').toLowerCase();
    if (accept && !accept.includes('text/html') && !accept.includes('*/*')) return false;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Frontend Serving (Vite Dev Middleware in Dev, Static dist/ in Production)
  // ---------------------------------------------------------------------------
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.use(async (req, res, next) => {
      if (!isHtmlPageCandidate(req)) {
        next();
        return;
      }
      try {
        const rawTemplate = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
        const rendered = await renderDynamicSpaHtml(rawTemplate, req);
        const transformed = await vite.transformIndexHtml(req.originalUrl, rendered.html);
        res.status(rendered.status).setHeader('Content-Type', 'text/html; charset=utf-8').send(transformed);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    const distIndexHtml = path.join(distDir, 'index.html');
    app.use(express.static(distDir, { index: false }));
    app.use(async (req, res) => {
      if (!isHtmlPageCandidate(req)) {
        res.status(404).end();
        return;
      }
      try {
        const rawTemplate = fs.readFileSync(distIndexHtml, 'utf8');
        const rendered = await renderDynamicSpaHtml(rawTemplate, req);
        res.status(rendered.status).setHeader('Content-Type', 'text/html; charset=utf-8').send(rendered.html);
      } catch {
        res.sendFile(distIndexHtml);
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NOVA SPORT server running on http://0.0.0.0:${PORT} (${IS_PROD ? 'prod' : 'dev'})`);
    // Start Telegram update receiver (auto-selects Polling when behind preview proxy or without webhook)
    setTimeout(() => {
      void initTelegramUpdateReceiver().catch(() => {});
    }, 1_000).unref();
    // Server-side 20h / 24h shipping SLA monitor (runs independently of browser sessions)
    setTimeout(() => {
      void runSlaMonitorSweep().catch(() => {});
    }, 30_000).unref();
    setInterval(() => {
      void runSlaMonitorSweep().catch(() => {});
    }, 5 * 60 * 1000).unref();
  });

  process.once('SIGTERM', stopTelegramPollingLoop);
  process.once('SIGINT', stopTelegramPollingLoop);
}

createApp().catch((err) => {
  console.error('Failed to start NOVA SPORT server:', err);
  process.exit(1);
});
