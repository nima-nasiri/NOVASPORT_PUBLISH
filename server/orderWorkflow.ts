import crypto from 'node:crypto';
import {
  buildAdminOrderApprovedNote,
  buildAdminOrderRejectedNote,
  buildAdminOrderRequestKeyboard,
  buildAdminReceiptRejectedMessage,
  buildCaption,
  buildCustomerPaymentConfirmedMessage,
  buildCustomerReceiptRejectedMessage,
  buildCustomerRequestRejectedMessage,
  sendTelegram,
  tgSendText,
  type TelegramOrderItem,
} from './telegram.ts';
import {
  allowsBankCardDispatch,
  canTransitionOrderStatus,
  isCancelledOrRejectedStatus,
  normalizeOrderStatus,
  requiresPaidPaymentForStatus,
} from './orderState.ts';
import {
  validateAdminPaymentConfirmation,
} from './paymentProof.ts';
import {
  deliverCustomerPaymentRequest,
} from './telegramCustomerFlow.ts';

export type AuthFailureCategory =
  | 'API_AUTH'
  | 'FIREBASE_AUTH'
  | 'FIRESTORE_RULES'
  | 'CONFLICT'
  | 'NETWORK'
  | 'VALIDATION'
  | 'UNKNOWN';

export interface FsDocMetaResult {
  status: number;
  data: Record<string, unknown> | null;
  rawFields?: Record<string, Record<string, unknown>>;
  updateTime?: string;
  errorMessage?: string;
}

export interface OrderWorkflowDeps {
  projectId: string;
  databaseId: string;
  inFlightOrderLocks: Set<string>;
  inFlightTelegramEvents: Set<string>;
  isRecentEvent: (eventId: string) => boolean;
  markEventSent: (eventId: string) => void;
  slaOverdueMs: number;
  fsTimestamp: (d?: Date | string) => unknown;
  encodeFsFields: (obj: Record<string, unknown>) => Record<string, unknown>;
  firestoreRestGet: (docPath: string, bearerToken?: string) => Promise<{ status: number; data: Record<string, unknown> | null }>;
  firestoreRestGetWithMeta: (docPath: string, bearerToken?: string) => Promise<FsDocMetaResult>;
  firestoreRestCommit: (
    writes: Array<Record<string, unknown>>,
    bearerToken: string,
    traceId?: string
  ) => Promise<{ ok: boolean; status: number; conflict?: boolean; error?: string; errorStatus?: string }>;
  firestoreRestPatch: (
    docPath: string,
    fieldsObj: Record<string, unknown>,
    bearerToken: string,
    serverTimestampFields?: string[]
  ) => Promise<{ ok: boolean; status: number; error?: string }>;
  firestoreRestCreate: (
    docPath: string,
    fieldsObj: Record<string, unknown>,
    bearerToken: string,
    serverTimestampFields?: string[]
  ) => Promise<{ ok: boolean; status: number; duplicate?: boolean; error?: string }>;
  createTelegramLogIdempotent: (
    eventId: string,
    type: string,
    bearerToken: string,
    orderId?: string,
    statusLabel?: string
  ) => Promise<'created' | 'duplicate' | 'error'>;
  getTelegramConfig: () => { configured: boolean; token: string; chatId: string };
  getCachedBotUsername: () => Promise<string>;
  getBankPaymentSettings: (bearerToken: string) => Promise<{
    complete: boolean;
    cardNumber: string;
    cardHolder: string;
    bankName: string;
    updatedAt: string | null;
  }>;
  getPublicStorePhone: () => Promise<string>;
  appendOrderHistory: (
    existing: unknown,
    entry: { type: string; from?: string; to: string; by?: string; note?: string }
  ) => Array<{ at: string; by: string; type: string; from: string; to: string; note: string }>;
  createAdminOrderActionUrls?: (orderId: string) => { approveUrl?: string; rejectUrl?: string } | undefined;
}

function docName(deps: OrderWorkflowDeps, relPath: string): string {
  return `projects/${deps.projectId}/databases/${deps.databaseId}/documents/${relPath}`;
}

function makeTraceId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function classifyCommitFailure(commitRes: {
  status: number;
  conflict?: boolean;
  errorStatus?: string;
}): AuthFailureCategory {
  if (commitRes.conflict) return 'CONFLICT';
  if (commitRes.status === 0 || commitRes.errorStatus === 'NETWORK_ERROR') return 'NETWORK';
  if (commitRes.status === 401 || commitRes.errorStatus === 'UNAUTHENTICATED') return 'FIREBASE_AUTH';
  if (commitRes.status === 403 || commitRes.errorStatus === 'PERMISSION_DENIED') return 'FIRESTORE_RULES';
  return 'UNKNOWN';
}

function summarizeWritePaths(writes: Array<Record<string, unknown>>): string[] {
  return writes.map((w) => {
    const upd = w.update as { name?: unknown } | undefined;
    const full = String(upd?.name || '');
    const marker = '/documents/';
    const idx = full.indexOf(marker);
    return idx >= 0 ? full.slice(idx + marker.length) : full.slice(0, 120);
  });
}

function formatCommitFailureDetail(commitRes: {
  status: number;
  errorStatus?: string;
  error?: string;
}): string {
  const parts: string[] = [];
  if (commitRes.status > 0) parts.push(`کد ${commitRes.status}`);
  if (commitRes.errorStatus) parts.push(commitRes.errorStatus);
  return parts.length > 0 ? ` (${parts.join(' / ')})` : '';
}

function sanitizeFirestoreErrorMsg(raw?: string | null): string {
  if (!raw) return '';
  return String(raw)
    .replace(/\beyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\b/g, '[jwt]')
    .replace(/\b[A-Za-z0-9\-_]{16,}\.[A-Za-z0-9\-_]{16,}\.[A-Za-z0-9\-_]{3,}\b/g, '[jwt]')
    .replace(/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\d{7,}/g, '[digits]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

export interface CommitTokenCheck {
  provider: string | null;
  audMatch: boolean | null;
  issMatch: boolean | null;
  expired: boolean | null;
  remainingSec: number | null;
  uidPresent: boolean;
  emailVerified: boolean | null;
  malformed: boolean;
}

export interface RuleAccessSummary {
  evaluationMode: 'STATIC_LOCAL_RULES_ONLY';
  perWriteExists: number;
  perWriteGet: number;
  perWriteGetAfter: number;
  totalCalls: number;
  uniqueDocs: number;
  singleDocLimit: number;
  commitLimit: number;
  withinLimits: boolean;
}

export interface ApprovalFailureRecord {
  traceId: string;
  at: string;
  orderId: string;
  orderCode: string;
  databaseId: string;
  method: 'POST:commit';
  httpStatus: number;
  errorStatus: string;
  errorMessage: string;
  authCategory: AuthFailureCategory;
  tokenCheck?: CommitTokenCheck;
  ruleAccess?: RuleAccessSummary;
  writes: DiagnosticWriteCheck[];
  issues: string[];
}

export function inspectCommitTokenClaims(token: string, expectedProjectId?: string): CommitTokenCheck {
  const empty: CommitTokenCheck = {
    provider: null,
    audMatch: null,
    issMatch: null,
    expired: null,
    remainingSec: null,
    uidPresent: false,
    emailVerified: null,
    malformed: true,
  };
  if (!token || typeof token !== 'string') return empty;
  const parts = token.split('.');
  if (parts.length !== 3) return empty;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      aud?: unknown;
      iss?: unknown;
      sub?: unknown;
      user_id?: unknown;
      exp?: unknown;
      email_verified?: unknown;
      firebase?: { sign_in_provider?: unknown };
    };
    const nowSec = Math.floor(Date.now() / 1000);
    const exp = typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp : null;
    const sub = String(payload.sub || payload.user_id || '').trim();
    const provider = payload.firebase?.sign_in_provider ? String(payload.firebase.sign_in_provider) : null;
    const expectedIss = expectedProjectId ? `https://securetoken.google.com/${expectedProjectId}` : '';
    return {
      provider,
      audMatch: expectedProjectId ? payload.aud === expectedProjectId : null,
      issMatch: expectedProjectId ? payload.iss === expectedIss : null,
      expired: exp !== null ? exp <= nowSec : null,
      remainingSec: exp !== null ? Math.round(exp - nowSec) : null,
      uidPresent: Boolean(sub && VALID_ID_RE.test(sub)),
      emailVerified: typeof payload.email_verified === 'boolean' ? payload.email_verified : null,
      malformed: false,
    };
  } catch {
    return empty;
  }
}

export function computeLocalRuleAccessSummary(writeCount: number): RuleAccessSummary {
  // Under local firestore.rules, admin UPDATE on products, variants, orders, discountCodes, and orderTrackers
  // each call isAdmin() -> exists(/admins/{uid}) + get(/admins/{uid}); zero getAfter/existsAfter calls.
  const n = Math.max(0, Math.floor(writeCount));
  const perWriteExists = 1;
  const perWriteGet = 1;
  const perWriteGetAfter = 0;
  const totalCalls = n * (perWriteExists + perWriteGet + perWriteGetAfter);
  const uniqueDocs = n > 0 ? 1 : 0;
  return {
    evaluationMode: 'STATIC_LOCAL_RULES_ONLY',
    perWriteExists,
    perWriteGet,
    perWriteGetAfter,
    totalCalls,
    uniqueDocs,
    singleDocLimit: 10,
    commitLimit: 20,
    withinLimits: perWriteExists + perWriteGet + perWriteGetAfter <= 10 && totalCalls <= 20,
  };
}

const MAX_RECENT_APPROVAL_FAILURES = 30;
const recentApprovalFailures: ApprovalFailureRecord[] = [];

function recordApprovalFailure(rec: ApprovalFailureRecord): void {
  recentApprovalFailures.unshift(rec);
  if (recentApprovalFailures.length > MAX_RECENT_APPROVAL_FAILURES) {
    recentApprovalFailures.length = MAX_RECENT_APPROVAL_FAILURES;
  }
}

export function getRecentApprovalFailures(filter?: {
  orderId?: string;
  traceId?: string;
}): ApprovalFailureRecord[] {
  const cleanOrderId = filter?.orderId ? String(filter.orderId).trim() : '';
  const cleanTraceId = filter?.traceId ? String(filter.traceId).trim() : '';
  if (cleanTraceId) {
    const exact = recentApprovalFailures.filter((r) => r.traceId === cleanTraceId);
    if (exact.length > 0) return exact;
  }
  if (cleanOrderId) {
    return recentApprovalFailures.filter((r) => r.orderId === cleanOrderId).slice(0, 10);
  }
  return recentApprovalFailures.slice(0, 10);
}

function summarizeRawWrites(writes: Array<Record<string, unknown>>): DiagnosticWriteCheck[] {
  return writes.map((w) => {
    const upd = w.update as { name?: unknown; fields?: Record<string, unknown> } | undefined;
    const full = String(upd?.name || '');
    const marker = '/documents/';
    const idx = full.indexOf(marker);
    const docPath = idx >= 0 ? full.slice(idx + marker.length) : full.slice(0, 120);
    const segs = docPath.split('/').filter(Boolean);
    const collection = segs.length >= 4 && segs[0] === 'products' && segs[2] === 'variants' ? 'products/variants' : segs[0] || 'unknown';
    const mask = (w.updateMask as { fieldPaths?: unknown } | undefined)?.fieldPaths;
    const fieldPaths = Array.isArray(mask)
      ? mask.map(String)
      : upd?.fields && typeof upd.fields === 'object'
        ? Object.keys(upd.fields)
        : [];
    const cur = w.currentDocument as { updateTime?: unknown } | undefined;
    return {
      collection,
      docPath,
      method: 'UPDATE',
      fieldPaths,
      hasUpdateTime: Boolean(cur?.updateTime),
      issues: [],
    };
  });
}

const VALID_ID_RE = /^[a-zA-Z0-9_\-]+$/;
const VALID_TRACK_KEY_RE = /^[a-f0-9]{64}$/;
const VALID_ORDER_CODE_RE = /^[A-Z0-9\-]+$/;
const ORDER_ALLOWED_KEYS = new Set([
  'id', 'orderCode', 'clientRef', 'customerUid', 'trackKey', 'itemIds',
  'customerName', 'phone', 'address', 'postalCode',
  'status', 'paymentStatus', 'paymentProvider', 'paymentRef', 'paidAt',
  'telegramChatId', 'telegramUserId', 'telegramUsername', 'telegramLinkedAt',
  'receiptPublicId', 'receiptFormat', 'receiptBytes', 'receiptReceivedAt', 'receiptTelegramFileId',
  'paymentReviewedAt', 'paymentReviewedBy', 'paymentAdminNote',
  'paymentVerificationMethod', 'paymentVerifiedByUid', 'paymentBankCreditVerified',
  'paymentReceiptSha256', 'paymentTxRefHash', 'paymentRiskLevel', 'paymentFlagCount', 'paymentProofId',
  'shippingDeadlineAt', 'slaWarning20hSentAt', 'slaOverdue24hSentAt',
  'shippingMethod', 'shippingCost', 'carrier', 'trackingCode', 'handedToCarrierAt',
  'subtotal', 'discountCode', 'discountAmount', 'total',
  'itemsSummary', 'measurements', 'notes',
  'stockReserved', 'stockReleased', 'stockReleasedAt',
  'reservationMinutes', 'reservationExpiresAt',
  'approvedAt', 'approvedBy', 'rejectedAt', 'rejectReason',
  'canceledAt', 'cancelReason', 'statusHistory',
  'createdAt', 'updatedAt',
]);
const ORDER_REQUIRED_KEYS = [
  'orderCode', 'clientRef', 'customerUid', 'trackKey', 'itemIds',
  'customerName', 'phone', 'address', 'status', 'paymentStatus',
  'shippingMethod', 'subtotal', 'total', 'stockReserved', 'stockReleased',
  'reservationMinutes', 'reservationExpiresAt', 'createdAt', 'updatedAt',
];
const PRODUCT_ALLOWED_KEYS = new Set([
  'id', 'name', 'code', 'price', 'salePrice', 'shortDescription', 'description',
  'images', 'imageAssets', 'categoryId', 'fabric', 'features', 'colors',
  'sizes', 'variants', 'stock', 'sizeStockEnabled', 'sizeChart', 'active',
  'deleted', 'deletedAt', 'isNew', 'isBestseller', 'createdAt', 'updatedAt',
]);
const VARIANT_ALLOWED_KEYS = new Set([
  'id', 'productId', 'variantId', 'size', 'color', 'sku', 'stock', 'active', 'lastOrderItemId', 'updatedAt',
]);
const TRACKER_ALLOWED_KEYS = new Set([
  'id', 'trackKey', 'orderId', 'orderCode', 'status', 'paymentStatus',
  'itemsSummary', 'items', 'shippingMethod', 'shippingCost',
  'carrier', 'trackingCode', 'handedToCarrierAt',
  'subtotal', 'discountAmount', 'total',
  'reservationExpiresAt', 'stockReleased', 'rejectReason', 'createdAt', 'updatedAt',
]);
const DISCOUNT_ALLOWED_KEYS = new Set([
  'id', 'code', 'percent', 'minTotal', 'active', 'startAt', 'expiresAt',
  'usageLimit', 'usageCount', 'lastOrderId', 'createdAt', 'updatedAt',
]);

const VALID_ADMIN_ROLES = new Set(['owner', 'admin']);
const VALID_ORDER_STATUSES = new Set([
  'awaiting_admin_confirmation', 'rejected', 'awaiting_payment',
  'payment_under_review', 'payment_rejected', 'paid',
  'ready_for_shipping', 'expired',
  'new', 'confirmed', 'preparing', 'processing',
  'handed_to_carrier', 'shipped', 'in_transit', 'shipping',
  'delivered', 'canceled', 'cancelled',
]);
const VALID_PAYMENT_STATUSES = new Set([
  'unpaid', 'pending_verification', 'receipt_received', 'under_review',
  'paid', 'rejected', 'failed', 'refunded',
]);
const SHIPPED_STATUSES_REQUIRE_PAID = new Set([
  'handed_to_carrier', 'shipped', 'in_transit', 'shipping', 'delivered',
]);
const ORDER_UPDATE_ALLOWED_PATCH_KEYS = new Set([
  'status', 'paymentStatus', 'paymentProvider', 'paymentRef', 'paidAt',
  'telegramChatId', 'telegramUserId', 'telegramUsername', 'telegramLinkedAt',
  'receiptPublicId', 'receiptFormat', 'receiptBytes', 'receiptReceivedAt', 'receiptTelegramFileId',
  'paymentReviewedAt', 'paymentReviewedBy', 'paymentAdminNote',
  'paymentVerificationMethod', 'paymentVerifiedByUid', 'paymentBankCreditVerified',
  'paymentReceiptSha256', 'paymentTxRefHash', 'paymentRiskLevel', 'paymentFlagCount', 'paymentProofId',
  'shippingDeadlineAt', 'slaWarning20hSentAt', 'slaOverdue24hSentAt',
  'shippingMethod', 'shippingCost', 'carrier', 'trackingCode', 'handedToCarrierAt',
  'total', 'notes', 'stockReserved', 'stockReleased', 'stockReleasedAt',
  'reservationMinutes', 'reservationExpiresAt',
  'approvedAt', 'approvedBy', 'rejectedAt', 'rejectReason',
  'canceledAt', 'cancelReason', 'statusHistory', 'updatedAt',
]);
const PRODUCT_UPDATE_ALLOWED_PATCH_KEYS = new Set([
  'name', 'code', 'price', 'salePrice', 'shortDescription', 'description',
  'images', 'imageAssets', 'categoryId', 'fabric', 'features', 'colors',
  'sizes', 'variants', 'stock', 'sizeStockEnabled', 'sizeChart', 'active',
  'deleted', 'deletedAt', 'isNew', 'isBestseller', 'updatedAt',
]);
const VARIANT_UPDATE_ALLOWED_PATCH_KEYS = new Set([
  'size', 'color', 'sku', 'stock', 'active', 'lastOrderItemId', 'updatedAt',
]);
const TRACKER_UPDATE_ALLOWED_PATCH_KEYS = new Set([
  'status', 'paymentStatus', 'shippingMethod', 'shippingCost',
  'carrier', 'trackingCode', 'handedToCarrierAt', 'total',
  'reservationExpiresAt', 'stockReleased', 'rejectReason', 'updatedAt',
]);
const DISCOUNT_UPDATE_ALLOWED_PATCH_KEYS = new Set([
  'percent', 'minTotal', 'active', 'startAt', 'expiresAt',
  'usageLimit', 'usageCount', 'lastOrderId', 'updatedAt',
]);

export function validateAdminDocForRules(
  status: number,
  data: Record<string, unknown> | null | undefined
): {
  ok: boolean;
  firebaseErrorCode: string | null;
  active: boolean | null;
  role: string | null;
} {
  if (status === 404) {
    return { ok: false, firebaseErrorCode: 'ADMIN_DOC_NOT_FOUND', active: null, role: null };
  }
  if (status === 403) {
    return { ok: false, firebaseErrorCode: 'ADMIN_DOC_PERMISSION_DENIED', active: null, role: null };
  }
  if (status !== 200 || !data) {
    return { ok: false, firebaseErrorCode: 'ADMIN_DOC_READ_FAILED', active: null, role: null };
  }
  const active = data.active === true;
  const hasRole = 'role' in data && data.role !== undefined;
  const roleStr = hasRole ? (typeof data.role === 'string' ? data.role : '__NON_STRING__') : null;
  if (!active) {
    return { ok: false, firebaseErrorCode: 'ADMIN_DOC_INACTIVE', active: false, role: roleStr };
  }
  if (!hasRole || typeof data.role !== 'string' || !VALID_ADMIN_ROLES.has(data.role)) {
    return { ok: false, firebaseErrorCode: 'ADMIN_DOC_INVALID_ROLE', active: true, role: roleStr };
  }
  return { ok: true, firebaseErrorCode: null, active: true, role: roleStr };
}

function wireTypeOf(rawFields: Record<string, Record<string, unknown>> | undefined, key: string): string | null {
  if (!rawFields || !(key in rawFields)) return null;
  const entry = rawFields[key];
  if (!entry || typeof entry !== 'object') return 'unknown';
  return Object.keys(entry)[0] || 'unknown';
}

function isWireTimestampOrNull(
  rawFields: Record<string, Record<string, unknown>> | undefined,
  key: string,
  required = false
): boolean {
  if (!rawFields) return true;
  if (!(key in rawFields)) return !required;
  const t = wireTypeOf(rawFields, key);
  if (required) return t === 'timestampValue';
  return t === 'timestampValue' || t === 'nullValue';
}

function isWireInt(
  rawFields: Record<string, Record<string, unknown>> | undefined,
  key: string
): boolean {
  if (!rawFields || !(key in rawFields)) return true;
  return wireTypeOf(rawFields, key) === 'integerValue';
}

function checkNonEmptyId(v: unknown): boolean {
  return typeof v === 'string' && v.length >= 1 && v.length <= 128 && VALID_ID_RE.test(v);
}

function checkOptionalStr(obj: Record<string, unknown>, key: string, maxLen: number): boolean {
  return !(key in obj) || (typeof obj[key] === 'string' && (obj[key] as string).length <= maxLen);
}

function checkOptionalNonNegNum(obj: Record<string, unknown>, key: string): boolean {
  return !(key in obj) || (typeof obj[key] === 'number' && Number.isFinite(obj[key] as number) && (obj[key] as number) >= 0);
}

function checkOptionalBool(obj: Record<string, unknown>, key: string): boolean {
  return !(key in obj) || typeof obj[key] === 'boolean';
}

export interface DiagnosticWriteCheck {
  collection: string;
  docPath: string;
  method: 'UPDATE';
  fieldPaths: string[];
  hasUpdateTime: boolean;
  issues: string[];
}

export function diagnoseApproveWritePlan(ctx: {
  orderId: string;
  order: Record<string, unknown>;
  orderRawFields?: Record<string, Record<string, unknown>>;
  orderPatch: Record<string, unknown>;
  products: Array<{
    id: string;
    data: Record<string, unknown>;
    rawFields?: Record<string, Record<string, unknown>>;
    patchFields: string[];
    hasUpdateTime: boolean;
    nextVariants?: Array<Record<string, unknown>>;
  }>;
  variants: Array<{
    productId: string;
    variantId: string;
    data: Record<string, unknown>;
    rawFields?: Record<string, Record<string, unknown>>;
    patch: Record<string, unknown>;
    hasUpdateTime: boolean;
  }>;
  discount?: {
    code: string;
    data: Record<string, unknown>;
    rawFields?: Record<string, Record<string, unknown>>;
    hasUpdateTime: boolean;
  } | null;
  tracker?: {
    trackKey: string;
    data: Record<string, unknown>;
    rawFields?: Record<string, Record<string, unknown>>;
    patch: Record<string, unknown>;
    hasUpdateTime?: boolean;
  } | null;
  serverToken: string;
  expectedProjectId?: string;
}): {
  ok: boolean;
  evaluationMode: 'STATIC_LOCAL_RULES_ONLY';
  tokenCheck: CommitTokenCheck;
  ruleAccess: RuleAccessSummary;
  authIssues: string[];
  writes: DiagnosticWriteCheck[];
  issues: string[];
} {
  const authIssues: string[] = [];
  const writes: DiagnosticWriteCheck[] = [];

  // 1) Decode JWT claims safely (no token, email, or raw UID printed)
  const tokenCheck = inspectCommitTokenClaims(ctx.serverToken, ctx.expectedProjectId);
  if (tokenCheck.malformed) {
    authIssues.push('auth.malformed_jwt');
  } else {
    if (tokenCheck.provider !== 'password') authIssues.push(`auth.provider=${tokenCheck.provider || 'missing'}`);
    if (tokenCheck.audMatch === false) authIssues.push('auth.aud_mismatch');
    if (tokenCheck.issMatch === false) authIssues.push('auth.iss_mismatch');
    if (tokenCheck.expired === true) authIssues.push('auth.token_expired');
    if (!tokenCheck.uidPresent) authIssues.push('auth.uid_missing_or_invalid');
  }

  // 2) Variants check (products/{pid}/variants/{vid})
  for (const v of ctx.variants) {
    const vi: string[] = [];
    const mergedV = { ...v.data, ...v.patch };
    if (!checkNonEmptyId(v.productId) || !checkNonEmptyId(v.variantId)) vi.push('invalid_id');
    const vExtra = Object.keys(mergedV).filter((k) => !VARIANT_ALLOWED_KEYS.has(k));
    if (vExtra.length) vi.push(`extra=[${vExtra.join(',')}]`);
    const vMissing = ['productId', 'variantId', 'size', 'color', 'sku', 'stock', 'active', 'updatedAt'].filter(
      (k) => !(k in mergedV) || mergedV[k] === undefined
    );
    if (vMissing.length) vi.push(`missing=[${vMissing.join(',')}]`);
    const badPatch = Object.keys(v.patch).filter((k) => !VARIANT_UPDATE_ALLOWED_PATCH_KEYS.has(k));
    if (badPatch.length) vi.push(`patch_disallowed=[${badPatch.join(',')}]`);
    if (mergedV.productId !== v.productId) vi.push('productId_mismatch');
    if (mergedV.variantId !== v.variantId) vi.push('variantId_mismatch');
    if (typeof mergedV.size !== 'string' || mergedV.size.length > 32) vi.push('size');
    if (typeof mergedV.color !== 'string' || mergedV.color.length > 64) vi.push('color');
    if (typeof mergedV.sku !== 'string' || mergedV.sku.length < 1 || mergedV.sku.length > 96) vi.push('sku');
    if (typeof mergedV.stock !== 'number' || !Number.isInteger(mergedV.stock) || mergedV.stock < 0) vi.push('stock');
    if (typeof mergedV.active !== 'boolean') vi.push('active');
    if (!isWireInt(v.rawFields, 'stock')) vi.push(`existing_stock_wire=${wireTypeOf(v.rawFields, 'stock')}`);
    if (v.rawFields && 'id' in v.rawFields) vi.push('stored_extra_id_field');
    if (v.rawFields && 'updatedAt' in v.rawFields && wireTypeOf(v.rawFields, 'updatedAt') !== 'timestampValue') {
      vi.push(`existing_updatedAt_wire=${wireTypeOf(v.rawFields, 'updatedAt')}`);
    }
    if (!checkOptionalStr(mergedV, 'lastOrderItemId', 128)) vi.push('lastOrderItemId');
    writes.push({
      collection: 'products/variants',
      docPath: `products/${v.productId}/variants/${v.variantId}`,
      method: 'UPDATE',
      fieldPaths: Object.keys(v.patch),
      hasUpdateTime: v.hasUpdateTime,
      issues: vi,
    });
  }

  // 3) Products check (products/{pid})
  for (const p of ctx.products) {
    const pi: string[] = [];
    if (!checkNonEmptyId(p.id)) pi.push('invalid_id');
    const pMissing = ['name', 'code', 'price', 'active', 'createdAt', 'updatedAt'].filter(
      (k) => !(k in p.data) || p.data[k] === undefined
    );
    if (pMissing.length) pi.push(`missing=[${pMissing.join(',')}]`);
    const pExtra = Object.keys(p.data).filter((k) => !PRODUCT_ALLOWED_KEYS.has(k));
    if (pExtra.length) pi.push(`extra=[${pExtra.join(',')}]`);
    const badPatch = p.patchFields.filter((k) => !PRODUCT_UPDATE_ALLOWED_PATCH_KEYS.has(k));
    if (badPatch.length) pi.push(`patch_disallowed=[${badPatch.join(',')}]`);
    if (typeof p.data.name !== 'string' || p.data.name.length < 1 || p.data.name.length > 160) pi.push('name');
    if (typeof p.data.code !== 'string' || p.data.code.length < 1 || p.data.code.length > 64 || !VALID_ID_RE.test(p.data.code)) pi.push('code');
    if (typeof p.data.price !== 'number' || p.data.price < 0) pi.push('price');
    if (!checkOptionalNonNegNum(p.data, 'salePrice')) pi.push('salePrice');
    if (!checkOptionalStr(p.data, 'shortDescription', 400)) pi.push('shortDescription');
    if (!checkOptionalStr(p.data, 'description', 4000)) pi.push('description');
    if ('categoryId' in p.data && (typeof p.data.categoryId !== 'string' || p.data.categoryId.length > 128 || !/^[a-zA-Z0-9_\-]*$/.test(p.data.categoryId))) pi.push('categoryId');
    if (!checkOptionalStr(p.data, 'fabric', 300)) pi.push('fabric');
    if (!checkOptionalNonNegNum(p.data, 'stock')) pi.push('stock');
    if (!checkOptionalBool(p.data, 'sizeStockEnabled')) pi.push('sizeStockEnabled');
    if (!checkOptionalBool(p.data, 'deleted')) pi.push('deleted');
    if (!checkOptionalBool(p.data, 'isNew')) pi.push('isNew');
    if (!checkOptionalBool(p.data, 'isBestseller')) pi.push('isBestseller');
    if (typeof p.data.active !== 'boolean') pi.push('active');
    if (p.data.deleted === true && p.data.active === true) pi.push('deleted_and_active');
    if (!isWireTimestampOrNull(p.rawFields, 'createdAt', true)) pi.push(`createdAt_wire=${wireTypeOf(p.rawFields, 'createdAt')}`);
    if (!isWireTimestampOrNull(p.rawFields, 'deletedAt', false)) pi.push(`deletedAt_wire=${wireTypeOf(p.rawFields, 'deletedAt')}`);
    if ('sizeChart' in p.data && (!p.data.sizeChart || typeof p.data.sizeChart !== 'object' || Array.isArray(p.data.sizeChart) || Object.keys(p.data.sizeChart as object).length > 10)) {
      pi.push('sizeChart');
    }
    if (p.rawFields && 'id' in p.rawFields) pi.push('stored_extra_id_field');
    if (p.rawFields && 'stock' in p.rawFields) {
      const stWire = wireTypeOf(p.rawFields, 'stock');
      if (stWire !== 'integerValue' && stWire !== 'doubleValue') pi.push(`existing_stock_wire=${stWire}`);
    }
    if (p.rawFields && 'updatedAt' in p.rawFields && wireTypeOf(p.rawFields, 'updatedAt') !== 'timestampValue') {
      pi.push(`existing_updatedAt_wire=${wireTypeOf(p.rawFields, 'updatedAt')}`);
    }
    const vs = p.nextVariants || (Array.isArray(p.data.variants) ? (p.data.variants as Array<Record<string, unknown>>) : []);
    if (vs.length > 80) pi.push(`variants.size=${vs.length}`);
    for (let viIdx = 0; viIdx < vs.length; viIdx += 1) {
      const vItem = vs[viIdx];
      if (!vItem || typeof vItem !== 'object' || Array.isArray(vItem)) {
        pi.push(`variants[${viIdx}].not_map`);
        continue;
      }
      const vExtraKeys = Object.keys(vItem).filter((k) => !['variantId', 'size', 'color', 'sku', 'stock', 'active'].includes(k));
      const vMissingKeys = ['variantId', 'size', 'color', 'sku', 'stock', 'active'].filter((k) => !(k in vItem));
      if (vExtraKeys.length) pi.push(`v[${viIdx}].extra=[${vExtraKeys.join(',')}]`);
      if (vMissingKeys.length) pi.push(`v[${viIdx}].missing=[${vMissingKeys.join(',')}]`);
      if (typeof vItem.variantId !== 'string' || vItem.variantId.length < 1 || vItem.variantId.length > 128) pi.push(`v[${viIdx}].variantId`);
      if (typeof vItem.size !== 'string' || vItem.size.length > 32) pi.push(`v[${viIdx}].size`);
      if (typeof vItem.color !== 'string' || vItem.color.length > 64) pi.push(`v[${viIdx}].color`);
      if (typeof vItem.sku !== 'string' || vItem.sku.length < 1 || vItem.sku.length > 96) pi.push(`v[${viIdx}].sku`);
      if (typeof vItem.stock !== 'number' || !Number.isFinite(vItem.stock) || vItem.stock < 0) pi.push(`v[${viIdx}].stock`);
      if (typeof vItem.active !== 'boolean') pi.push(`v[${viIdx}].active`);
    }
    for (const lk of ['images', 'features', 'colors', 'sizes'] as const) {
      if (lk in p.data) {
        const max = lk === 'images' ? 12 : 20;
        const arr = p.data[lk];
        if (!Array.isArray(arr) || arr.length > max || arr.some((el) => typeof el !== 'string' || el.length > 500)) {
          pi.push(lk);
        }
      }
    }
    if ('imageAssets' in p.data) {
      const arr = p.data.imageAssets;
      if (!Array.isArray(arr) || arr.length > 12) {
        pi.push('imageAssets.size');
      } else {
        for (let aiIdx = 0; aiIdx < arr.length; aiIdx += 1) {
          const aItem = arr[aiIdx] as Record<string, unknown>;
          if (
            !aItem ||
            typeof aItem !== 'object' ||
            Array.isArray(aItem) ||
            Object.keys(aItem).some((k) => !['url', 'publicId', 'isPrimary'].includes(k)) ||
            typeof aItem.url !== 'string' ||
            aItem.url.length < 1 ||
            aItem.url.length > 500
          ) {
            pi.push(`imageAssets[${aiIdx}]`);
          } else {
            if ('publicId' in aItem && (typeof aItem.publicId !== 'string' || aItem.publicId.length > 200)) pi.push(`imageAssets[${aiIdx}].publicId`);
            if ('isPrimary' in aItem && typeof aItem.isPrimary !== 'boolean') pi.push(`imageAssets[${aiIdx}].isPrimary`);
          }
        }
      }
    }
    writes.push({
      collection: 'products',
      docPath: `products/${p.id}`,
      method: 'UPDATE',
      fieldPaths: p.patchFields,
      hasUpdateTime: p.hasUpdateTime,
      issues: pi,
    });
  }

  // 4) Discount check (discountCodes/{code})
  if (ctx.discount) {
    const di: string[] = [];
    const d = ctx.discount.data;
    const dMissing = ['code', 'percent', 'minTotal', 'active', 'usageLimit', 'usageCount', 'createdAt', 'updatedAt'].filter(
      (k) => !(k in d) || d[k] === undefined
    );
    if (dMissing.length) di.push(`missing=[${dMissing.join(',')}]`);
    const dExtra = Object.keys(d).filter((k) => !DISCOUNT_ALLOWED_KEYS.has(k));
    if (dExtra.length) di.push(`extra=[${dExtra.join(',')}]`);
    if (d.code !== ctx.discount.code) di.push('code_mismatch');
    if (typeof d.code !== 'string' || d.code.length < 2 || d.code.length > 40 || !/^[A-Z0-9_\-]+$/.test(d.code)) di.push('code_regex');
    if (typeof d.percent !== 'number' || d.percent < 1 || d.percent > 90) di.push('percent');
    if (typeof d.minTotal !== 'number' || d.minTotal < 0) di.push('minTotal');
    if (typeof d.active !== 'boolean') di.push('active');
    if (!Number.isInteger(d.usageLimit) || (d.usageLimit as number) < 0 || !isWireInt(ctx.discount.rawFields, 'usageLimit')) di.push(`usageLimit_wire=${wireTypeOf(ctx.discount.rawFields, 'usageLimit')}`);
    if (!Number.isInteger(d.usageCount) || (d.usageCount as number) < 0) di.push('usageCount');
    if (!isWireTimestampOrNull(ctx.discount.rawFields, 'createdAt', true)) di.push(`createdAt_wire=${wireTypeOf(ctx.discount.rawFields, 'createdAt')}`);
    if (ctx.discount.rawFields && 'id' in ctx.discount.rawFields) di.push('stored_extra_id_field');
    if (!isWireTimestampOrNull(ctx.discount.rawFields, 'startAt', false)) di.push(`startAt_wire=${wireTypeOf(ctx.discount.rawFields, 'startAt')}`);
    if (!isWireTimestampOrNull(ctx.discount.rawFields, 'expiresAt', false)) di.push(`expiresAt_wire=${wireTypeOf(ctx.discount.rawFields, 'expiresAt')}`);
    writes.push({
      collection: 'discountCodes',
      docPath: `discountCodes/${ctx.discount.code}`,
      method: 'UPDATE',
      fieldPaths: ['usageCount', 'lastOrderId'],
      hasUpdateTime: ctx.discount.hasUpdateTime,
      issues: di,
    });
  }

  // 5) Order check (orders/{orderId})
  const oi: string[] = [];
  if (!checkNonEmptyId(ctx.orderId)) oi.push('invalid_id');
  const mergedOrder = { ...ctx.order, ...ctx.orderPatch };
  const oMissing = ORDER_REQUIRED_KEYS.filter((k) => !(k in mergedOrder) || mergedOrder[k] === undefined);
  if (oMissing.length) oi.push(`missing=[${oMissing.join(',')}]`);
  const oExtra = Object.keys(mergedOrder).filter((k) => !ORDER_ALLOWED_KEYS.has(k));
  if (oExtra.length) oi.push(`extra=[${oExtra.join(',')}]`);
  const badOrderPatch = Object.keys(ctx.orderPatch).filter((k) => !ORDER_UPDATE_ALLOWED_PATCH_KEYS.has(k));
  if (badOrderPatch.length) oi.push(`patch_disallowed=[${badOrderPatch.join(',')}]`);
  if (typeof mergedOrder.orderCode !== 'string' || mergedOrder.orderCode.length < 3 || mergedOrder.orderCode.length > 32 || !VALID_ORDER_CODE_RE.test(mergedOrder.orderCode)) oi.push('orderCode');
  if (typeof mergedOrder.clientRef !== 'string' || mergedOrder.clientRef.length < 12 || mergedOrder.clientRef.length > 128 || !VALID_ID_RE.test(mergedOrder.clientRef)) oi.push('clientRef');
  if (!checkNonEmptyId(mergedOrder.customerUid)) oi.push('customerUid');
  if (typeof mergedOrder.trackKey !== 'string' || !VALID_TRACK_KEY_RE.test(mergedOrder.trackKey)) oi.push('trackKey');
  if (!Array.isArray(mergedOrder.itemIds) || mergedOrder.itemIds.length < 1 || mergedOrder.itemIds.length > 5) {
    oi.push('itemIds');
  } else {
    for (let ii = 0; ii < mergedOrder.itemIds.length; ii += 1) {
      if (!checkNonEmptyId(mergedOrder.itemIds[ii])) oi.push(`itemIds[${ii}]`);
    }
  }
  if (typeof mergedOrder.customerName !== 'string' || mergedOrder.customerName.length < 1 || mergedOrder.customerName.length > 120) oi.push('customerName');
  if (typeof mergedOrder.phone !== 'string' || mergedOrder.phone.length < 7 || mergedOrder.phone.length > 24) oi.push('phone');
  if (typeof mergedOrder.address !== 'string' || mergedOrder.address.length < 5 || mergedOrder.address.length > 600) oi.push('address');
  if (!checkOptionalStr(mergedOrder, 'postalCode', 20)) oi.push('postalCode');
  if (!VALID_ORDER_STATUSES.has(String(mergedOrder.status || ''))) oi.push('status');
  if (!VALID_PAYMENT_STATUSES.has(String(mergedOrder.paymentStatus || ''))) oi.push('paymentStatus');
  if (SHIPPED_STATUSES_REQUIRE_PAID.has(String(mergedOrder.status || '')) && mergedOrder.paymentStatus !== 'paid') oi.push('unpaid_ship_guard');
  if (!['post', 'tipax'].includes(String(mergedOrder.shippingMethod || ''))) oi.push('shippingMethod');
  for (const nk of ['subtotal', 'total', 'shippingCost', 'discountAmount', 'receiptBytes'] as const) {
    if (nk === 'subtotal' || nk === 'total') {
      if (typeof mergedOrder[nk] !== 'number' || !Number.isFinite(mergedOrder[nk] as number) || (mergedOrder[nk] as number) < 0) oi.push(nk);
    } else if (!checkOptionalNonNegNum(mergedOrder, nk)) {
      oi.push(nk);
    }
  }
  for (const [sk, maxLen] of [
    ['paymentProvider', 64], ['paymentRef', 128], ['telegramChatId', 64], ['telegramUserId', 64],
    ['telegramUsername', 80], ['receiptPublicId', 200], ['receiptFormat', 16], ['receiptTelegramFileId', 200],
    ['paymentReviewedBy', 80], ['paymentAdminNote', 500], ['carrier', 100], ['trackingCode', 100],
    ['discountCode', 64], ['itemsSummary', 1000], ['measurements', 1000], ['notes', 1000],
    ['approvedBy', 80], ['rejectReason', 500], ['cancelReason', 500],
  ] as const) {
    if (!checkOptionalStr(mergedOrder, sk, maxLen)) oi.push(sk);
  }
  if (typeof mergedOrder.stockReserved !== 'boolean') oi.push('stockReserved');
  if (typeof mergedOrder.stockReleased !== 'boolean') oi.push('stockReleased');
  if (typeof mergedOrder.reservationMinutes !== 'number' || !Number.isInteger(mergedOrder.reservationMinutes) || mergedOrder.reservationMinutes < 15 || mergedOrder.reservationMinutes > 1440) {
    oi.push('reservationMinutes');
  }
  if (!isWireTimestampOrNull(ctx.orderRawFields, 'createdAt', true)) oi.push(`createdAt_wire=${wireTypeOf(ctx.orderRawFields, 'createdAt')}`);
  if (!isWireTimestampOrNull(ctx.orderRawFields, 'reservationExpiresAt', true)) oi.push(`reservationExpiresAt_wire=${wireTypeOf(ctx.orderRawFields, 'reservationExpiresAt')}`);
  if (ctx.orderRawFields && 'updatedAt' in ctx.orderRawFields && wireTypeOf(ctx.orderRawFields, 'updatedAt') !== 'timestampValue') {
    oi.push(`existing_updatedAt_wire=${wireTypeOf(ctx.orderRawFields, 'updatedAt')}`);
  }
  for (const tk of [
    'paidAt', 'telegramLinkedAt', 'receiptReceivedAt', 'paymentReviewedAt',
    'shippingDeadlineAt', 'slaWarning20hSentAt', 'slaOverdue24hSentAt',
    'handedToCarrierAt', 'stockReleasedAt', 'rejectedAt', 'canceledAt',
  ]) {
    if (!isWireTimestampOrNull(ctx.orderRawFields, tk, false)) oi.push(`${tk}_wire=${wireTypeOf(ctx.orderRawFields, tk)}`);
  }
  if (ctx.orderRawFields && 'id' in ctx.orderRawFields) oi.push('stored_extra_id_field');
  if (!isWireInt(ctx.orderRawFields, 'reservationMinutes')) oi.push(`reservationMinutes_wire=${wireTypeOf(ctx.orderRawFields, 'reservationMinutes')}`);
  if (Array.isArray(mergedOrder.statusHistory)) {
    if (mergedOrder.statusHistory.length > 25) oi.push('statusHistory.size');
    for (let hi = 0; hi < mergedOrder.statusHistory.length; hi += 1) {
      const hItem = mergedOrder.statusHistory[hi];
      if (!hItem || typeof hItem !== 'object' || Array.isArray(hItem)) {
        oi.push(`statusHistory[${hi}].not_map`);
      } else {
        const hExtra = Object.keys(hItem as Record<string, unknown>).filter((k) => !['at', 'by', 'type', 'from', 'to', 'note'].includes(k));
        if (hExtra.length) oi.push(`statusHistory[${hi}].extra=[${hExtra.join(',')}]`);
      }
    }
  } else if ('statusHistory' in mergedOrder) {
    oi.push('statusHistory.not_list');
  }
  writes.push({
    collection: 'orders',
    docPath: `orders/${ctx.orderId}`,
    method: 'UPDATE',
    fieldPaths: Object.keys(ctx.orderPatch),
    hasUpdateTime: true,
    issues: oi,
  });

  // 6) Tracker check (orderTrackers/{trackKey})
  if (ctx.tracker) {
    const ti: string[] = [];
    const mergedT = { ...ctx.tracker.data, ...ctx.tracker.patch };
    const tMissing = ['trackKey', 'orderId', 'orderCode', 'status', 'paymentStatus', 'shippingMethod', 'subtotal', 'total', 'createdAt', 'updatedAt'].filter(
      (k) => !(k in mergedT) || mergedT[k] === undefined
    );
    if (tMissing.length) ti.push(`missing=[${tMissing.join(',')}]`);
    const tExtra = Object.keys(mergedT).filter((k) => !TRACKER_ALLOWED_KEYS.has(k));
    if (tExtra.length) ti.push(`extra=[${tExtra.join(',')}]`);
    const badTPatch = Object.keys(ctx.tracker.patch).filter((k) => !TRACKER_UPDATE_ALLOWED_PATCH_KEYS.has(k));
    if (badTPatch.length) ti.push(`patch_disallowed=[${badTPatch.join(',')}]`);
    if (mergedT.trackKey !== ctx.tracker.trackKey || !VALID_TRACK_KEY_RE.test(ctx.tracker.trackKey)) ti.push('key_mismatch');
    if (!checkNonEmptyId(mergedT.orderId)) ti.push('orderId');
    if (typeof mergedT.orderCode !== 'string' || mergedT.orderCode.length < 3 || mergedT.orderCode.length > 32 || !VALID_ORDER_CODE_RE.test(mergedT.orderCode)) ti.push('orderCode');
    if (!VALID_ORDER_STATUSES.has(String(mergedT.status || ''))) ti.push('status');
    if (!VALID_PAYMENT_STATUSES.has(String(mergedT.paymentStatus || ''))) ti.push('paymentStatus');
    if (!['post', 'tipax'].includes(String(mergedT.shippingMethod || ''))) ti.push('shippingMethod');
    if (!checkOptionalNonNegNum(mergedT, 'shippingCost')) ti.push('shippingCost');
    if (!checkOptionalNonNegNum(mergedT, 'discountAmount')) ti.push('discountAmount');
    if (typeof mergedT.subtotal !== 'number' || mergedT.subtotal < 0) ti.push('subtotal');
    if (typeof mergedT.total !== 'number' || mergedT.total < 0) ti.push('total');
    if (!checkOptionalStr(mergedT, 'itemsSummary', 1000)) ti.push('itemsSummary');
    if (!checkOptionalStr(mergedT, 'carrier', 100)) ti.push('carrier');
    if (!checkOptionalStr(mergedT, 'trackingCode', 100)) ti.push('trackingCode');
    if (!checkOptionalStr(mergedT, 'rejectReason', 500)) ti.push('rejectReason');
    if (!checkOptionalBool(mergedT, 'stockReleased')) ti.push('stockReleased');
    if (!isWireTimestampOrNull(ctx.tracker.rawFields, 'createdAt', true)) ti.push(`createdAt_wire=${wireTypeOf(ctx.tracker.rawFields, 'createdAt')}`);
    if (ctx.tracker.rawFields && 'id' in ctx.tracker.rawFields) ti.push('stored_extra_id_field');
    if (!isWireTimestampOrNull(ctx.tracker.rawFields, 'handedToCarrierAt', false)) ti.push(`handedToCarrierAt_wire=${wireTypeOf(ctx.tracker.rawFields, 'handedToCarrierAt')}`);
    if ('items' in mergedT) {
      if (!Array.isArray(mergedT.items) || mergedT.items.length > 5) {
        ti.push('items.size');
      } else if (mergedT.items.length > 0) {
        const it0 = mergedT.items[0] as Record<string, unknown>;
        if (!it0 || typeof it0 !== 'object' || Array.isArray(it0) || Object.keys(it0).some((k) => !['productName', 'productCode', 'size', 'color', 'quantity'].includes(k))) {
          ti.push('items[0]');
        }
      }
    }
    writes.push({
      collection: 'orderTrackers',
      docPath: `orderTrackers/${ctx.tracker.trackKey}`,
      method: 'UPDATE',
      fieldPaths: Object.keys(ctx.tracker.patch),
      hasUpdateTime: Boolean(ctx.tracker.hasUpdateTime),
      issues: ti,
    });
  }

  const issues: string[] = [...authIssues];
  for (const w of writes) {
    for (const iss of w.issues) {
      issues.push(`${w.collection}(${w.docPath.split('/').pop()}).${iss}`);
    }
  }
  const ruleAccess = computeLocalRuleAccessSummary(writes.length);
  return {
    ok: issues.length === 0,
    evaluationMode: 'STATIC_LOCAL_RULES_ONLY',
    tokenCheck,
    ruleAccess,
    authIssues,
    writes,
    issues,
  };
}

export async function runApproveOrderDiagnostic(
  deps: OrderWorkflowDeps,
  params: {
    orderId: string;
    traceId?: string;
    serverToken: string;
    adminUid?: string | null;
    adminDocStatus?: number | null;
    adminDocData?: Record<string, unknown> | null;
    adminProvider?: string | null;
  }
): Promise<{
  ok: boolean;
  traceId: string;
  projectId: string;
  databaseId: string;
  orderId: string;
  orderCode: string | null;
  status: string | null;
  paymentStatus: string | null;
  stockReserved: boolean | null;
  canApproveTransition: boolean;
  transitionReason: string | null;
  bankSettingsComplete: boolean;
  evaluationMode: 'STATIC_LOCAL_RULES_ONLY';
  tokenCheck: CommitTokenCheck;
  ruleAccess: RuleAccessSummary;
  authCategory: AuthFailureCategory | null;
  admin: {
    uid: string | null;
    provider: string | null;
    adminDocStatus: number | null;
    active: boolean | null;
    role: string | null;
    validForRules: boolean;
    errorCode: string | null;
  };
  reads: Array<{ collection: string; docPath: string; status: number; hasUpdateTime: boolean }>;
  writes: DiagnosticWriteCheck[];
  issues: string[];
  recentFailures: ApprovalFailureRecord[];
}> {
  const traceId = makeTraceId('diag');
  const recentFailures = getRecentApprovalFailures({ orderId: params.orderId, traceId: params.traceId });
  const reads: Array<{ collection: string; docPath: string; status: number; hasUpdateTime: boolean }> = [];
  const tokenCheck = inspectCommitTokenClaims(params.serverToken, deps.projectId);
  const adminCheck = validateAdminDocForRules(params.adminDocStatus ?? 0, params.adminDocData ?? null);
  const adminInfo = {
    uid: params.adminUid ?? null,
    provider: params.adminProvider ?? null,
    adminDocStatus: params.adminDocStatus ?? null,
    active: adminCheck.active,
    role: adminCheck.role,
    validForRules: adminCheck.ok && params.adminProvider === 'password',
    errorCode: adminCheck.firebaseErrorCode,
  };

  const paymentMeta = await deps.firestoreRestGetWithMeta('storeSettings/payment', params.serverToken);
  reads.push({
    collection: 'storeSettings',
    docPath: 'storeSettings/payment',
    status: paymentMeta.status,
    hasUpdateTime: Boolean(paymentMeta.updateTime),
  });
  const bankSettings = await deps.getBankPaymentSettings(params.serverToken);
  const ordRes = await deps.firestoreRestGetWithMeta(`orders/${encodeURIComponent(params.orderId)}`, params.serverToken);
  reads.push({
    collection: 'orders',
    docPath: `orders/${params.orderId}`,
    status: ordRes.status,
    hasUpdateTime: Boolean(ordRes.updateTime),
  });

  if (ordRes.status !== 200 || !ordRes.data) {
    const authCat: AuthFailureCategory = ordRes.status === 403 ? 'FIRESTORE_RULES' : ordRes.status === 401 ? 'FIREBASE_AUTH' : 'UNKNOWN';
    return {
      ok: false,
      traceId,
      projectId: deps.projectId,
      databaseId: deps.databaseId,
      orderId: params.orderId,
      orderCode: null,
      status: null,
      paymentStatus: null,
      stockReserved: null,
      canApproveTransition: false,
      transitionReason: ordRes.status === 403 ? 'orders_get_permission_denied' : `orders_get_http_${ordRes.status}`,
      bankSettingsComplete: bankSettings.complete,
      evaluationMode: 'STATIC_LOCAL_RULES_ONLY',
      tokenCheck,
      ruleAccess: computeLocalRuleAccessSummary(0),
      authCategory: authCat,
      admin: adminInfo,
      reads,
      writes: [],
      issues: [`orders(${params.orderId}).get_http=${ordRes.status}`],
      recentFailures,
    };
  }

  const order = ordRes.data;
  const orderCode = String(order.orderCode || params.orderId);
  const curStatus = String(order.status || 'awaiting_admin_confirmation');
  const curPay = String(order.paymentStatus || 'unpaid');
  const transCheck = canTransitionOrderStatus(curStatus, 'awaiting_payment', { paymentStatus: curPay });

  const settingsRes = await deps.firestoreRestGet('storeSettings/main', params.serverToken);
  reads.push({ collection: 'storeSettings', docPath: 'storeSettings/main', status: settingsRes.status, hasUpdateTime: false });
  const settings = settingsRes.status === 200 && settingsRes.data ? settingsRes.data : {};
  const reservationMinutes = Math.max(15, Math.min(1440, Math.floor(Number(settings.reservationMinutes || order.reservationMinutes || 60))));
  const reservationExpiresDate = new Date(Date.now() + reservationMinutes * 60 * 1000);

  const diagVariants: Array<{
    productId: string;
    variantId: string;
    data: Record<string, unknown>;
    rawFields?: Record<string, Record<string, unknown>>;
    patch: Record<string, unknown>;
    hasUpdateTime: boolean;
  }> = [];
  const diagProducts: Array<{
    id: string;
    data: Record<string, unknown>;
    rawFields?: Record<string, Record<string, unknown>>;
    patchFields: string[];
    hasUpdateTime: boolean;
    nextVariants?: Array<Record<string, unknown>>;
  }> = [];
  let diagDiscount: {
    code: string;
    data: Record<string, unknown>;
    rawFields?: Record<string, Record<string, unknown>>;
    hasUpdateTime: boolean;
  } | null = null;
  let diagTracker: {
    trackKey: string;
    data: Record<string, unknown>;
    rawFields?: Record<string, Record<string, unknown>>;
    patch: Record<string, unknown>;
    hasUpdateTime?: boolean;
  } | null = null;
  const readIssues: string[] = [];

  if (order.stockReserved !== true) {
    const itemIds = Array.isArray(order.itemIds) ? order.itemIds.map(String) : [];
    const variantNeeds = new Map<string, { productId: string; variantId: string; qty: number; lastItemId: string }>();
    for (const itemId of itemIds) {
      const itRes = await deps.firestoreRestGet(`orderItems/${encodeURIComponent(itemId)}`, params.serverToken);
      reads.push({ collection: 'orderItems', docPath: `orderItems/${itemId}`, status: itRes.status, hasUpdateTime: false });
      if (itRes.status !== 200 || !itRes.data) {
        readIssues.push(`orderItems(${itemId}).get_http=${itRes.status}`);
        continue;
      }
      const pid = String(itRes.data.productId || '').trim();
      const vid = String(itRes.data.variantId || '').trim();
      const qty = Math.max(1, Math.floor(Number(itRes.data.quantity || 1)));
      const k = `${pid}::${vid}`;
      const prev = variantNeeds.get(k);
      if (prev) {
        prev.qty += qty;
        prev.lastItemId = itemId;
      } else {
        variantNeeds.set(k, { productId: pid, variantId: vid, qty, lastItemId: itemId });
      }
    }

    const updatedStocksByProduct = new Map<string, Map<string, number>>();
    const prodMetaMap = new Map<string, FsDocMetaResult>();
    for (const pid of new Set([...variantNeeds.values()].map((v) => v.productId))) {
      const pRes = await deps.firestoreRestGetWithMeta(`products/${encodeURIComponent(pid)}`, params.serverToken);
      reads.push({ collection: 'products', docPath: `products/${pid}`, status: pRes.status, hasUpdateTime: Boolean(pRes.updateTime) });
      if (pRes.status !== 200 || !pRes.data) {
        readIssues.push(`products(${pid}).get_http=${pRes.status}`);
      } else {
        prodMetaMap.set(pid, pRes);
      }
    }

    for (const need of variantNeeds.values()) {
      const vRes = await deps.firestoreRestGetWithMeta(
        `products/${encodeURIComponent(need.productId)}/variants/${encodeURIComponent(need.variantId)}`,
        params.serverToken
      );
      reads.push({
        collection: 'products/variants',
        docPath: `products/${need.productId}/variants/${need.variantId}`,
        status: vRes.status,
        hasUpdateTime: Boolean(vRes.updateTime),
      });
      if (vRes.status !== 200 || !vRes.data) {
        readIssues.push(`variants(${need.variantId}).get_http=${vRes.status}`);
        continue;
      }
      const nextStock = Math.max(0, Math.floor(Number(vRes.data.stock ?? 0)) - need.qty);
      if (!updatedStocksByProduct.has(need.productId)) updatedStocksByProduct.set(need.productId, new Map());
      updatedStocksByProduct.get(need.productId)!.set(need.variantId, nextStock);
      const patch: Record<string, unknown> = { stock: nextStock };
      if (/^[a-zA-Z0-9_\-]{1,128}$/.test(need.lastItemId)) patch.lastOrderItemId = need.lastItemId;
      diagVariants.push({
        productId: need.productId,
        variantId: need.variantId,
        data: vRes.data,
        rawFields: vRes.rawFields,
        patch,
        hasUpdateTime: Boolean(vRes.updateTime),
      });
    }

    for (const [pid, vStockMap] of updatedStocksByProduct.entries()) {
      const pMeta = prodMetaMap.get(pid);
      if (!pMeta?.data) continue;
      if (Array.isArray(pMeta.data.variants) && pMeta.data.variants.length > 0) {
        const nextVariants = (pMeta.data.variants as Array<Record<string, unknown>>).map((v) => {
          const vid = String(v.variantId || '');
          return vStockMap.has(vid) ? { ...v, stock: Math.max(0, Math.floor(Number(vStockMap.get(vid)!))) } : v;
        });
        diagProducts.push({
          id: pid,
          data: pMeta.data,
          rawFields: pMeta.rawFields,
          patchFields: ['variants', 'stock'],
          hasUpdateTime: Boolean(pMeta.updateTime),
          nextVariants,
        });
      } else if (vStockMap.has('DEFAULT')) {
        diagProducts.push({
          id: pid,
          data: pMeta.data,
          rawFields: pMeta.rawFields,
          patchFields: ['stock'],
          hasUpdateTime: Boolean(pMeta.updateTime),
        });
      }
    }

    const discountCode = String(order.discountCode || '').trim().toUpperCase();
    if (discountCode) {
      const dRes = await deps.firestoreRestGetWithMeta(`discountCodes/${encodeURIComponent(discountCode)}`, params.serverToken);
      reads.push({ collection: 'discountCodes', docPath: `discountCodes/${discountCode}`, status: dRes.status, hasUpdateTime: Boolean(dRes.updateTime) });
      if (dRes.status === 200 && dRes.data) {
        diagDiscount = { code: discountCode, data: dRes.data, rawFields: dRes.rawFields, hasUpdateTime: Boolean(dRes.updateTime) };
      }
    }
  }

  const orderPatchFields = {
    status: 'awaiting_payment',
    paymentStatus: 'unpaid',
    stockReserved: true,
    stockReleased: false,
    approvedAt: deps.fsTimestamp(new Date()),
    approvedBy: 'diagnostic',
    reservationMinutes,
    reservationExpiresAt: deps.fsTimestamp(reservationExpiresDate),
    statusHistory: deps.appendOrderHistory(order.statusHistory, {
      type: 'order_approved',
      from: curStatus,
      to: 'awaiting_payment',
      by: 'diagnostic',
      note: 'dry-run',
    }),
  };

  const trackKey = order.trackKey ? String(order.trackKey) : '';
  if (trackKey) {
    const trRes = await deps.firestoreRestGetWithMeta(`orderTrackers/${encodeURIComponent(trackKey)}`, params.serverToken);
    reads.push({ collection: 'orderTrackers', docPath: `orderTrackers/${trackKey}`, status: trRes.status, hasUpdateTime: Boolean(trRes.updateTime) });
    if (trRes.status === 200 && trRes.data) {
      diagTracker = {
        trackKey,
        data: trRes.data,
        rawFields: trRes.rawFields,
        hasUpdateTime: Boolean(trRes.updateTime),
        patch: {
          status: 'awaiting_payment',
          paymentStatus: 'unpaid',
          reservationExpiresAt: deps.fsTimestamp(reservationExpiresDate),
          stockReleased: false,
        },
      };
    } else if (trRes.status === 403) {
      readIssues.push(`orderTrackers.get_http=403`);
    }
  }

  const report = diagnoseApproveWritePlan({
    orderId: params.orderId,
    order,
    orderRawFields: ordRes.rawFields,
    orderPatch: orderPatchFields,
    products: diagProducts,
    variants: diagVariants,
    discount: diagDiscount,
    tracker: diagTracker,
    serverToken: params.serverToken,
    expectedProjectId: deps.projectId,
  });

  const allIssues = [...readIssues, ...report.issues];
  if (!adminInfo.validForRules && adminCheck.firebaseErrorCode) {
    allIssues.unshift(`admin.${adminCheck.firebaseErrorCode}`);
  }
  const has403Read = reads.some((r) => r.status === 403);
  const authCategory: AuthFailureCategory | null =
    !adminInfo.validForRules ? 'FIRESTORE_RULES' : has403Read || report.issues.length > 0 ? 'FIRESTORE_RULES' : null;

  return {
    ok: allIssues.length === 0 && bankSettings.complete && (transCheck.ok || curStatus === 'awaiting_payment'),
    traceId,
    projectId: deps.projectId,
    databaseId: deps.databaseId,
    orderId: params.orderId,
    orderCode,
    status: curStatus,
    paymentStatus: curPay,
    stockReserved: Boolean(order.stockReserved),
    canApproveTransition: transCheck.ok,
    transitionReason: transCheck.ok ? null : transCheck.reason || null,
    bankSettingsComplete: bankSettings.complete,
    evaluationMode: 'STATIC_LOCAL_RULES_ONLY',
    tokenCheck: report.tokenCheck,
    ruleAccess: report.ruleAccess,
    authCategory,
    admin: adminInfo,
    reads,
    writes: report.writes,
    issues: allIssues,
    recentFailures,
  };
}

export async function createOrderTelegramDeepLink(
  deps: OrderWorkflowDeps,
  params: {
    orderId: string;
    orderCode: string;
    customerUid: string;
    bearerToken: string;
  }
): Promise<{ ok: boolean; botUsername?: string; deepLink?: string; expiresAt?: string; error?: string }> {
  const tg = deps.getTelegramConfig();
  if (!tg.token) return { ok: false, error: 'telegram_not_configured' };

  const botUsername = await deps.getCachedBotUsername();
  if (!botUsername) return { ok: false, error: 'bot_username_unavailable' };

  const rawToken = crypto.randomBytes(24).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);

  const created = await deps.firestoreRestCreate(
    `telegramOrderLinks/${tokenHash}`,
    {
      tokenHash,
      orderId: params.orderId,
      orderCode: params.orderCode,
      customerUid: params.customerUid,
      used: false,
      expiresAt: deps.fsTimestamp(expiresAt),
    },
    params.bearerToken,
    ['createdAt', 'updatedAt']
  );

  if (!created.ok) return { ok: false, error: 'payment_link_store_failed' };

  return {
    ok: true,
    botUsername,
    deepLink: `https://t.me/${botUsername}?start=${rawToken}`,
    expiresAt: expiresAt.toISOString(),
  };
}

export async function loadOrderTelegramItems(
  deps: OrderWorkflowDeps,
  order: Record<string, unknown>,
  bearerToken: string,
  includeLiveStock = false
): Promise<TelegramOrderItem[]> {
  const itemIds = Array.isArray(order.itemIds) ? order.itemIds.map(String) : [];
  const items: TelegramOrderItem[] = [];
  for (const itemId of itemIds.slice(0, 5)) {
    const { status: itStatus, data: item } = await deps.firestoreRestGet(
      `orderItems/${encodeURIComponent(itemId)}`,
      bearerToken
    );
    if (itStatus !== 200 || !item) continue;

    let liveStock: number | null = null;
    if (includeLiveStock && item.productId && item.variantId) {
      const vRes = await deps.firestoreRestGet(
        `products/${encodeURIComponent(String(item.productId))}/variants/${encodeURIComponent(String(item.variantId))}`,
        bearerToken
      );
      if (vRes.status === 200 && vRes.data && vRes.data.stock != null) {
        liveStock = Math.max(0, Math.floor(Number(vRes.data.stock)));
      }
    }

    items.push({
      name: String(item.productName || ''),
      code: String(item.productCode || ''),
      variantSku: String(item.variantSku || item.productCode || ''),
      size: String(item.size || ''),
      color: String(item.color || ''),
      suggestedSize: String(item.suggestedSize || ''),
      fit: String(item.fit || ''),
      measurements: String(item.measurements || ''),
      liveStock,
      qty: Number(item.quantity || 1),
      price: Number(item.price || 0),
      imageUrl: String(item.imageUrl || ''),
    });
  }
  return items;
}

export async function dispatchAdminOrderNotification(
  deps: OrderWorkflowDeps,
  params: {
    orderId: string;
    order: Record<string, unknown>;
    bearerToken: string;
    forceResend?: boolean;
  }
): Promise<{
  ok: boolean;
  duplicate?: boolean;
  method?: string;
  messageId?: number | null;
  messageIds?: number[];
  notes?: string;
  error?: string;
}> {
  const tg = deps.getTelegramConfig();
  if (!tg.configured) return { ok: false, error: 'telegram_secrets_missing' };

  const eventId = `order-${params.orderId}`;
  if (!params.forceResend) {
    if (deps.isRecentEvent(eventId) || deps.inFlightTelegramEvents.has(eventId)) {
      return { ok: true, duplicate: true };
    }
    const existingLog = await deps.firestoreRestGet(
      `telegramLogs/${encodeURIComponent(eventId)}`,
      params.bearerToken
    );
    if (existingLog.status === 200 && existingLog.data) {
      deps.markEventSent(eventId);
      return { ok: true, duplicate: true };
    }
  }

  const order = params.order;
  const orderStatus = String(order.status || 'awaiting_admin_confirmation');
  const isPendingConfirm =
    orderStatus === 'awaiting_admin_confirmation' || orderStatus === 'new';

  const tgItems = await loadOrderTelegramItems(deps, order, params.bearerToken, true);
  const { caption, extra, imageUrls } = buildCaption({
    type: 'order',
    items: tgItems,
    customer: {
      name: String(order.customerName || ''),
      phone: String(order.phone || ''),
      address: String(order.address || ''),
      postal_code: String(order.postalCode || ''),
    },
    measurementsText: String(order.measurements || ''),
    orderCode: String(order.orderCode || ''),
    orderId: params.orderId,
    subtotal: Number(order.subtotal || 0),
    discountAmount: Number(order.discountAmount || 0),
    discountCode: String(order.discountCode || ''),
    shippingCost: Number(order.shippingCost || 0),
    shippingMethod: String(order.shippingMethod || 'post'),
    total: Number(order.total || 0),
    paymentStatus: String(order.paymentStatus || 'unpaid'),
    orderStatus,
    createdAt: order.createdAt ? String(order.createdAt) : null,
  });

  const lockToken = params.forceResend ? `resend:${params.orderId}:${Date.now()}` : eventId;
  deps.inFlightTelegramEvents.add(lockToken);
  try {
    const actionUrls = isPendingConfirm ? deps.createAdminOrderActionUrls?.(params.orderId) : undefined;
    const sent = await sendTelegram({
      token: tg.token,
      chatId: tg.chatId,
      caption,
      extra,
      imageUrls,
      ...(isPendingConfirm ? { replyMarkup: buildAdminOrderRequestKeyboard(params.orderId, actionUrls) } : {}),
    });

    if (!sent.ok) {
      return { ok: false, error: sent.error || 'telegram_send_failed' };
    }

    const logId = params.forceResend
      ? `order-resend-${params.orderId}-${Date.now()}`.slice(0, 128)
      : eventId;
    if (!params.forceResend) deps.markEventSent(eventId);
    await deps.createTelegramLogIdempotent(
      logId,
      'order',
      params.bearerToken,
      params.orderId,
      sent.messageId ? `${params.forceResend ? 'resend' : 'sent'}:${sent.messageId}` : 'sent'
    );

    return {
      ok: true,
      method: sent.method,
      messageId: sent.messageId ?? null,
      messageIds: sent.messageIds ?? [],
      notes: sent.notes || '',
    };
  } finally {
    deps.inFlightTelegramEvents.delete(lockToken);
  }
}

export async function executeApproveOrderRequest(
  deps: OrderWorkflowDeps,
  params: {
    orderId: string;
    actorLabel: string;
    note?: string;
    serverToken: string;
  }
): Promise<{
  ok: boolean;
  httpStatus: number;
  traceId?: string;
  authCategory?: AuthFailureCategory;
  failingPath?: string;
  writePaths?: string[];
  writes?: DiagnosticWriteCheck[];
  errorStatus?: string;
  errorMessage?: string;
  diagnosticIssues?: string[];
  duplicate?: boolean;
  error?: string;
  message?: string;
  orderCode?: string;
  status?: string;
  reservationExpiresAt?: string;
  customerLinked?: boolean;
  cardSentToCustomer?: boolean;
  deepLink?: string | null;
}> {
  const { orderId, actorLabel, note, serverToken } = params;
  const traceId = makeTraceId('apr');
  if (deps.inFlightOrderLocks.has(orderId)) {
    return {
      ok: false,
      httpStatus: 409,
      traceId,
      authCategory: 'CONFLICT',
      error: 'order_busy',
      message: 'عملیات دیگری روی این سفارش در حال انجام است.',
    };
  }

  deps.inFlightOrderLocks.add(orderId);
  try {
    // Require complete bank payment card BEFORE reserving stock or approving payment
    const bankSettings = await deps.getBankPaymentSettings(serverToken);
    if (!bankSettings.complete) {
      return {
        ok: false,
        httpStatus: 400,
        traceId,
        authCategory: 'VALIDATION',
        error: 'bank_settings_incomplete',
        message:
          'تنظیمات کارت بانکی در پنل مدیریت ← تنظیمات فروشگاه کامل نشده است. پیش از تأیید سفارش، شماره کارت ۱۶ رقمی، نام صاحب کارت و نام بانک را ثبت کنید.',
      };
    }

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const ordRes = await deps.firestoreRestGetWithMeta(
        `orders/${encodeURIComponent(orderId)}`,
        serverToken
      );
      if (ordRes.status === 403 || ordRes.status === 401) {
        const authCategory: AuthFailureCategory = ordRes.status === 403 ? 'FIRESTORE_RULES' : 'FIREBASE_AUTH';
        console.error(
          `[executeApproveOrderRequest] get failed: trace=${traceId} db=${deps.databaseId} method=GET path=orders/${orderId} http=${ordRes.status} authCategory=${authCategory}`
        );
        return {
          ok: false,
          httpStatus: ordRes.status,
          traceId,
          authCategory,
          failingPath: `orders/${orderId}`,
          error: ordRes.status === 403 ? 'order_read_permission_denied' : 'order_read_unauthenticated',
          message: `خواندن سفارش برای تأیید با خطای دسترسی مواجه شد (کد ${ordRes.status} / ${traceId}).`,
        };
      }
      if (ordRes.status !== 200 || !ordRes.data) {
        return { ok: false, httpStatus: 404, traceId, error: 'order_not_found', message: 'سفارش یافت نشد.' };
      }

      const order = ordRes.data;
      const orderCode = String(order.orderCode || orderId);
      const curStatus = String(order.status || 'awaiting_admin_confirmation');

      if (curStatus === 'awaiting_payment') {
        return {
          ok: true,
          httpStatus: 200,
          traceId,
          duplicate: true,
          orderCode,
          status: 'awaiting_payment',
          customerLinked: Boolean(order.telegramChatId),
          cardSentToCustomer: false,
          message: 'این سفارش قبلاً تأیید شده و در انتظار واریز مشتری است.',
        };
      }

      const transCheck = canTransitionOrderStatus(curStatus, 'awaiting_payment', {
        paymentStatus: String(order.paymentStatus || 'unpaid'),
      });
      if (!transCheck.ok) {
        return {
          ok: false,
          httpStatus: 409,
          traceId,
          authCategory: 'VALIDATION',
          error: 'invalid_order_transition',
          message: transCheck.reason || 'این سفارش در وضعیت قابل تأیید درخواست نیست.',
        };
      }

      const settingsRes = await deps.firestoreRestGet('storeSettings/main', serverToken);
      const settings = settingsRes.status === 200 && settingsRes.data ? settingsRes.data : {};
      const reservationMinutes = Math.max(
        15,
        Math.min(1440, Math.floor(Number(settings.reservationMinutes || order.reservationMinutes || 60)))
      );
      const reservationExpiresDate = new Date(Date.now() + reservationMinutes * 60 * 1000);

      const writes: Array<Record<string, unknown>> = [];
      const needStockReserve = order.stockReserved !== true;

      const diagVariants: Array<{
        productId: string;
        variantId: string;
        data: Record<string, unknown>;
        rawFields?: Record<string, Record<string, unknown>>;
        patch: Record<string, unknown>;
        hasUpdateTime: boolean;
      }> = [];
      const diagProducts: Array<{
        id: string;
        data: Record<string, unknown>;
        rawFields?: Record<string, Record<string, unknown>>;
        patchFields: string[];
        hasUpdateTime: boolean;
        nextVariants?: Array<Record<string, unknown>>;
      }> = [];
      let diagDiscount: {
        code: string;
        data: Record<string, unknown>;
        rawFields?: Record<string, Record<string, unknown>>;
        hasUpdateTime: boolean;
      } | null = null;
      let diagTracker: {
        trackKey: string;
        data: Record<string, unknown>;
        rawFields?: Record<string, Record<string, unknown>>;
        patch: Record<string, unknown>;
        hasUpdateTime?: boolean;
      } | null = null;

      if (needStockReserve) {
        const itemIds = Array.isArray(order.itemIds) ? order.itemIds.map(String) : [];
        if (itemIds.length === 0) {
          return {
            ok: false,
            httpStatus: 400,
            traceId,
            authCategory: 'VALIDATION',
            error: 'order_items_missing',
            message: 'اقلام سفارش برای بررسی موجودی یافت نشد.',
          };
        }

        const variantNeeds = new Map<
          string,
          { productId: string; variantId: string; qty: number; label: string; lastItemId: string }
        >();
        for (const itemId of itemIds) {
          const itRes = await deps.firestoreRestGet(`orderItems/${encodeURIComponent(itemId)}`, serverToken);
          if (itRes.status === 403 || itRes.status === 401) {
            const authCategory: AuthFailureCategory = itRes.status === 403 ? 'FIRESTORE_RULES' : 'FIREBASE_AUTH';
            console.error(
              `[executeApproveOrderRequest] get failed: trace=${traceId} db=${deps.databaseId} method=GET path=orderItems/${itemId} http=${itRes.status} authCategory=${authCategory}`
            );
            return {
              ok: false,
              httpStatus: itRes.status,
              traceId,
              authCategory,
              failingPath: `orderItems/${itemId}`,
              error: 'order_item_read_denied',
              message: `دسترسی به ردیف سفارش برای بررسی موجودی رد شد (کد ${itRes.status} / ${traceId}).`,
            };
          }
          if (itRes.status !== 200 || !itRes.data) {
            return {
              ok: false,
              httpStatus: 404,
              traceId,
              error: 'order_item_missing',
              message: `ردیف سفارش ${itemId} یافت نشد.`,
            };
          }
          const it = itRes.data;
          const productId = String(it.productId || '').trim();
          const variantId = String(it.variantId || '').trim();
          const qty = Math.max(1, Math.floor(Number(it.quantity || 1)));
          const label = `${String(it.productName || productId)} (${[it.size, it.color].filter(Boolean).join(' / ')})`;
          const k = `${productId}::${variantId}`;
          const prev = variantNeeds.get(k);
          if (prev) {
            prev.qty += qty;
            prev.lastItemId = itemId;
          } else {
            variantNeeds.set(k, { productId, variantId, qty, label, lastItemId: itemId });
          }
        }

        const uniqueProductIds = [...new Set([...variantNeeds.values()].map((v) => v.productId))];
        const productMetaMap = new Map<string, FsDocMetaResult>();
        for (const pid of uniqueProductIds) {
          const pRes = await deps.firestoreRestGetWithMeta(`products/${encodeURIComponent(pid)}`, serverToken);
          if (pRes.status === 403 || pRes.status === 401) {
            const authCategory: AuthFailureCategory = pRes.status === 403 ? 'FIRESTORE_RULES' : 'FIREBASE_AUTH';
            console.error(
              `[executeApproveOrderRequest] get failed: trace=${traceId} db=${deps.databaseId} method=GET path=products/${pid} http=${pRes.status} authCategory=${authCategory}`
            );
            return {
              ok: false,
              httpStatus: pRes.status,
              traceId,
              authCategory,
              failingPath: `products/${pid}`,
              error: 'product_read_denied',
              message: `دسترسی به اطلاعات محصول رد شد (کد ${pRes.status} / ${traceId}).`,
            };
          }
          if (pRes.status !== 200 || !pRes.data || pRes.data.active !== true || pRes.data.deleted === true) {
            return {
              ok: false,
              httpStatus: 409,
              traceId,
              error: 'product_unavailable',
              message: `محصول مرتبط با این سفارش دیگر در فروشگاه فعال نیست.`,
            };
          }
          productMetaMap.set(pid, pRes);
        }

        const updatedStocksByProduct = new Map<string, Map<string, number>>();
        for (const need of variantNeeds.values()) {
          const vPath = `products/${need.productId}/variants/${need.variantId}`;
          const vRes = await deps.firestoreRestGetWithMeta(
            `products/${encodeURIComponent(need.productId)}/variants/${encodeURIComponent(need.variantId)}`,
            serverToken
          );
          if (vRes.status === 403 || vRes.status === 401) {
            const authCategory: AuthFailureCategory = vRes.status === 403 ? 'FIRESTORE_RULES' : 'FIREBASE_AUTH';
            console.error(
              `[executeApproveOrderRequest] get failed: trace=${traceId} db=${deps.databaseId} method=GET path=${vPath} http=${vRes.status} authCategory=${authCategory}`
            );
            return {
              ok: false,
              httpStatus: vRes.status,
              traceId,
              authCategory,
              failingPath: vPath,
              error: 'variant_read_denied',
              message: `دسترسی به تنوع/موجودی محصول رد شد (کد ${vRes.status} / ${traceId}).`,
            };
          }
          if (vRes.status !== 200 || !vRes.data || vRes.data.active !== true) {
            return {
              ok: false,
              httpStatus: 409,
              traceId,
              error: 'variant_unavailable',
              message: `تنوع انتخاب‌شده برای «${need.label}» فعال نیست یا یافت نشد.`,
            };
          }
          const available = Math.max(0, Math.floor(Number(vRes.data.stock ?? 0)));
          if (available < need.qty) {
            return {
              ok: false,
              httpStatus: 409,
              traceId,
              error: 'insufficient_stock',
              message:
                available === 0
                  ? `موجودی «${need.label}» تمام شده است؛ لطفاً درخواست را رد کنید.`
                  : `موجودی «${need.label}» فقط ${available} عدد است (درخواستی: ${need.qty}).`,
            };
          }

          const newStock = available - need.qty;
          if (!updatedStocksByProduct.has(need.productId)) {
            updatedStocksByProduct.set(need.productId, new Map());
          }
          updatedStocksByProduct.get(need.productId)!.set(need.variantId, newStock);

          const hasValidLastItemId = /^[a-zA-Z0-9_\-]{1,128}$/.test(need.lastItemId);
          const variantPatch: Record<string, unknown> = { stock: newStock };
          const variantMask = ['stock'];
          if (hasValidLastItemId) {
            variantPatch.lastOrderItemId = need.lastItemId;
            variantMask.push('lastOrderItemId');
          }
          diagVariants.push({
            productId: need.productId,
            variantId: need.variantId,
            data: vRes.data,
            rawFields: vRes.rawFields,
            patch: variantPatch,
            hasUpdateTime: Boolean(vRes.updateTime),
          });
          writes.push({
            update: {
              name: docName(deps, vPath),
              fields: deps.encodeFsFields(variantPatch),
            },
            updateMask: { fieldPaths: variantMask },
            updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
            ...(vRes.updateTime
              ? { currentDocument: { updateTime: vRes.updateTime } }
              : { currentDocument: { exists: true } }),
          });
        }

        for (const [pid, vStockMap] of updatedStocksByProduct.entries()) {
          const prodMeta = productMetaMap.get(pid);
          if (!prodMeta?.data) continue;
          const pData = prodMeta.data;
          if (Array.isArray(pData.variants) && pData.variants.length > 0) {
            const nextVariants = (pData.variants as Array<Record<string, unknown>>).map((v) => {
              const vid = String(v.variantId || '');
              return vStockMap.has(vid) ? { ...v, stock: Math.max(0, Math.floor(Number(vStockMap.get(vid)!))) } : v;
            });
            const nextTotal = nextVariants.reduce(
              (sum, v) => sum + (v.active !== false ? Math.max(0, Math.floor(Number(v.stock || 0))) : 0),
              0
            );
            diagProducts.push({
              id: pid,
              data: pData,
              rawFields: prodMeta.rawFields,
              patchFields: ['variants', 'stock'],
              hasUpdateTime: Boolean(prodMeta.updateTime),
              nextVariants,
            });
            writes.push({
              update: {
                name: docName(deps, `products/${pid}`),
                fields: deps.encodeFsFields({ variants: nextVariants, stock: nextTotal }),
              },
              updateMask: { fieldPaths: ['variants', 'stock'] },
              updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
              ...(prodMeta.updateTime
                ? { currentDocument: { updateTime: prodMeta.updateTime } }
                : { currentDocument: { exists: true } }),
            });
          } else if (vStockMap.has('DEFAULT')) {
            diagProducts.push({
              id: pid,
              data: pData,
              rawFields: prodMeta.rawFields,
              patchFields: ['stock'],
              hasUpdateTime: Boolean(prodMeta.updateTime),
            });
            writes.push({
              update: {
                name: docName(deps, `products/${pid}`),
                fields: deps.encodeFsFields({ stock: Math.max(0, Math.floor(Number(vStockMap.get('DEFAULT')!))) }),
              },
              updateMask: { fieldPaths: ['stock'] },
              updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
              ...(prodMeta.updateTime
                ? { currentDocument: { updateTime: prodMeta.updateTime } }
                : { currentDocument: { exists: true } }),
            });
          }
        }

        const discountCode = String(order.discountCode || '').trim().toUpperCase();
        if (discountCode) {
          const dRes = await deps.firestoreRestGetWithMeta(
            `discountCodes/${encodeURIComponent(discountCode)}`,
            serverToken
          );
          if (dRes.status === 200 && dRes.data) {
            const dUsageLimit = Math.max(0, Math.floor(Number(dRes.data.usageLimit || 0)));
            const dUsageCount = Math.max(0, Math.floor(Number(dRes.data.usageCount || 0)));
            if (dUsageLimit > 0 && dUsageCount >= dUsageLimit) {
              return {
                ok: false,
                httpStatus: 409,
                error: 'discount_limit_reached',
                message: `ظرفیت استفاده از کد تخفیف «${discountCode}» تکمیل شده است.`,
              };
            }
            diagDiscount = {
              code: discountCode,
              data: dRes.data,
              rawFields: dRes.rawFields,
              hasUpdateTime: Boolean(dRes.updateTime),
            };
            writes.push({
              update: {
                name: docName(deps, `discountCodes/${discountCode}`),
                fields: deps.encodeFsFields({
                  usageCount: dUsageCount + 1,
                  lastOrderId: orderId,
                }),
              },
              updateMask: { fieldPaths: ['usageCount', 'lastOrderId'] },
              updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
              ...(dRes.updateTime
                ? { currentDocument: { updateTime: dRes.updateTime } }
                : { currentDocument: { exists: true } }),
            });
          }
        }
      }

      const now = new Date();
      const historyNote = note?.trim()
        ? `موجودی و سفارش تأیید شد (${note.trim()})`
        : 'موجودی سایز انتخابی توسط مدیر تأیید شد و سفارش آماده دریافت شماره کارت است';

      const orderPatchFields = {
        status: 'awaiting_payment',
        paymentStatus: 'unpaid',
        stockReserved: true,
        stockReleased: false,
        approvedAt: deps.fsTimestamp(now),
        approvedBy: actorLabel.slice(0, 80),
        reservationMinutes,
        reservationExpiresAt: deps.fsTimestamp(reservationExpiresDate),
        statusHistory: deps.appendOrderHistory(order.statusHistory, {
          type: 'order_approved',
          from: curStatus,
          to: 'awaiting_payment',
          by: actorLabel,
          note: historyNote,
        }),
      };

      writes.push({
        update: {
          name: docName(deps, `orders/${orderId}`),
          fields: deps.encodeFsFields(orderPatchFields),
        },
        updateMask: { fieldPaths: Object.keys(orderPatchFields) },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        ...(ordRes.updateTime
          ? { currentDocument: { updateTime: ordRes.updateTime } }
          : { currentDocument: { exists: true } }),
      });

      const trackKey = order.trackKey ? String(order.trackKey) : '';
      if (trackKey) {
        const trRes = await deps.firestoreRestGetWithMeta(`orderTrackers/${encodeURIComponent(trackKey)}`, serverToken);
        if (trRes.status === 200 && trRes.data) {
          const trackerPatch = {
            status: 'awaiting_payment',
            paymentStatus: 'unpaid',
            reservationExpiresAt: deps.fsTimestamp(reservationExpiresDate),
            stockReleased: false,
          };
          diagTracker = {
            trackKey,
            data: trRes.data,
            rawFields: trRes.rawFields,
            patch: trackerPatch,
            hasUpdateTime: Boolean(trRes.updateTime),
          };
          writes.push({
            update: {
              name: docName(deps, `orderTrackers/${trackKey}`),
              fields: deps.encodeFsFields(trackerPatch),
            },
            updateMask: { fieldPaths: ['status', 'paymentStatus', 'reservationExpiresAt', 'stockReleased'] },
            updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
            ...(trRes.updateTime
              ? { currentDocument: { updateTime: trRes.updateTime } }
              : { currentDocument: { exists: true } }),
          });
        } else {
          console.warn(
            `[executeApproveOrderRequest] skip tracker: trace=${traceId} order=${orderCode} trackerStatus=${trRes.status}`
          );
        }
      }

      const commitRes = await deps.firestoreRestCommit(writes, serverToken, traceId);
      if (commitRes.ok) {
        const tg = deps.getTelegramConfig();
        const customerChatId = order.telegramChatId ? String(order.telegramChatId) : '';
        const storePhone = await deps.getPublicStorePhone();
        let cardSentToCustomer = false;

        if (customerChatId && allowsBankCardDispatch('awaiting_payment', 'unpaid')) {
          const delivery = await deliverCustomerPaymentRequest(
            {
              firestoreRestGet: deps.firestoreRestGet,
              createTelegramLogIdempotent: deps.createTelegramLogIdempotent,
              getBankPaymentSettings: deps.getBankPaymentSettings,
              getTelegramToken: () => deps.getTelegramConfig().token,
              getPublicStorePhone: deps.getPublicStorePhone,
              sendText: tgSendText,
            },
            {
              orderId,
              order: {
                ...order,
                orderCode,
                status: 'awaiting_payment',
                paymentStatus: 'unpaid',
              },
              bearerToken: serverToken,
            }
          );
          cardSentToCustomer = delivery.customerNotified;
        }

        const linkRes = await createOrderTelegramDeepLink(deps, {
          orderId,
          orderCode,
          customerUid: String(order.customerUid || ''),
          bearerToken: serverToken,
        });

        if (tg.configured) {
          const adminEventId = `admin-approved-${orderId}`;
          const existingAdmin = await deps.firestoreRestGet(
            `telegramLogs/${encodeURIComponent(adminEventId)}`,
            serverToken
          );
          if (existingAdmin.status !== 200) {
            const adminSent = await tgSendText(
              tg.token,
              tg.chatId,
              buildAdminOrderApprovedNote({
                orderCode,
                actorLabel,
                customerLinked: Boolean(customerChatId),
                cardSentToCustomer,
              })
            );
            if (adminSent.ok) {
              await deps.createTelegramLogIdempotent(
                adminEventId,
                'admin_order_approved',
                serverToken,
                orderId,
                adminSent.messageId ? `sent:${adminSent.messageId}` : 'sent'
              );
            }
          }
        }

        return {
          ok: true,
          httpStatus: 200,
          traceId,
          orderCode,
          status: 'awaiting_payment',
          reservationExpiresAt: reservationExpiresDate.toISOString(),
          customerLinked: Boolean(customerChatId),
          cardSentToCustomer,
          deepLink: linkRes.ok ? linkRes.deepLink || null : null,
        };
      }

      if (commitRes.conflict && attempt < 3) {
        continue;
      }

      const authCategory = classifyCommitFailure(commitRes);
      const writePaths = summarizeWritePaths(writes);
      const sanitizedErrorMsg = sanitizeFirestoreErrorMsg(commitRes.error);
      const tokenCheck = inspectCommitTokenClaims(serverToken, deps.projectId);
      const ruleAccess = computeLocalRuleAccessSummary(writes.length);
      const diagReport =
        authCategory === 'FIRESTORE_RULES'
          ? diagnoseApproveWritePlan({
              orderId,
              order,
              orderRawFields: ordRes.rawFields,
              orderPatch: orderPatchFields,
              products: diagProducts,
              variants: diagVariants,
              discount: diagDiscount,
              tracker: diagTracker,
              serverToken,
              expectedProjectId: deps.projectId,
            })
          : null;
      const ruleIssues = diagReport ? diagReport.issues : [];
      const diagnosticWrites = diagReport ? diagReport.writes : summarizeRawWrites(writes);
      if (!commitRes.conflict) {
        recordApprovalFailure({
          traceId,
          at: new Date().toISOString(),
          orderId,
          orderCode,
          databaseId: deps.databaseId,
          method: 'POST:commit',
          httpStatus: commitRes.status,
          errorStatus: commitRes.errorStatus || 'UNKNOWN',
          errorMessage: sanitizedErrorMsg,
          authCategory,
          tokenCheck,
          ruleAccess,
          writes: diagnosticWrites,
          issues: ruleIssues,
        });
      }
      const diagSummary = ruleIssues.length > 0 ? ` issues=${ruleIssues.join(';')}` : ' issues=none_detected';
      console.error(
        `[executeApproveOrderRequest] commit failed: trace=${traceId} db=${deps.databaseId} method=POST:commit order=${orderCode} http=${commitRes.status} status=${commitRes.errorStatus || 'UNKNOWN'} authCategory=${authCategory} token={provider=${tokenCheck.provider || 'missing'},audMatch=${String(tokenCheck.audMatch)},issMatch=${String(tokenCheck.issMatch)},expired=${String(tokenCheck.expired)},uidPresent=${tokenCheck.uidPresent}} ruleCalls=${ruleAccess.totalCalls}/${ruleAccess.commitLimit} paths=${writePaths.join(',')}${sanitizedErrorMsg ? ` msg=${JSON.stringify(sanitizedErrorMsg)}` : ''}${diagSummary}`
      );

      const extraHint = ruleIssues.length > 0 ? ` [${ruleIssues.slice(0, 3).join(', ')}]` : '';
      return {
        ok: false,
        httpStatus: commitRes.conflict ? 409 : authCategory === 'FIRESTORE_RULES' ? 403 : 502,
        traceId,
        authCategory,
        writePaths,
        writes: diagnosticWrites,
        errorStatus: commitRes.errorStatus || undefined,
        ...(sanitizedErrorMsg ? { errorMessage: sanitizedErrorMsg } : {}),
        ...(ruleIssues.length > 0 ? { diagnosticIssues: ruleIssues } : {}),
        error: commitRes.conflict ? 'concurrent_stock_conflict' : 'order_approve_commit_failed',
        orderCode,
        message: commitRes.conflict
          ? 'تغییر هم‌زمان در موجودی رخ داد. لطفاً دوباره امتحان کنید.'
          : `ثبت تأیید سفارش در پایگاه داده ناموفق بود${formatCommitFailureDetail(commitRes)} [پیگیری: ${traceId}]${extraHint}.`,
      };
    }

    return { ok: false, httpStatus: 409, traceId, authCategory: 'CONFLICT', error: 'concurrent_stock_conflict', message: 'تضاد هم‌زمانی رخ داد.' };
  } finally {
    deps.inFlightOrderLocks.delete(orderId);
  }
}

export async function executeRejectOrderRequest(
  deps: OrderWorkflowDeps,
  params: {
    orderId: string;
    reason: string;
    actorLabel: string;
    serverToken: string;
  }
): Promise<{
  ok: boolean;
  httpStatus: number;
  error?: string;
  message?: string;
  orderCode?: string;
  status?: string;
  duplicate?: boolean;
  stockReleased?: boolean;
  customerNotified?: boolean;
}> {
  const { orderId, reason, actorLabel, serverToken } = params;
  const cleanReason = String(reason || '').trim().slice(0, 500);
  if (cleanReason.length < 3) {
    return {
      ok: false,
      httpStatus: 400,
      error: 'reason_required',
      message: 'لطفاً دلیل رد درخواست سفارش را وارد کنید (حداقل ۳ کاراکتر).',
    };
  }

  if (deps.inFlightOrderLocks.has(orderId)) {
    return {
      ok: false,
      httpStatus: 409,
      error: 'order_busy',
      message: 'عملیات دیگری روی این سفارش در حال انجام است.',
    };
  }

  deps.inFlightOrderLocks.add(orderId);
  try {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const ordRes = await deps.firestoreRestGetWithMeta(
        `orders/${encodeURIComponent(orderId)}`,
        serverToken
      );
      if (ordRes.status !== 200 || !ordRes.data) {
        return { ok: false, httpStatus: 404, error: 'order_not_found', message: 'سفارش یافت نشد.' };
      }

      const order = ordRes.data;
      const orderCode = String(order.orderCode || orderId);
      const curStatus = String(order.status || 'awaiting_admin_confirmation');
      const curPaymentStatus = String(order.paymentStatus || 'unpaid');

      if (curPaymentStatus === 'paid') {
        return {
          ok: false,
          httpStatus: 409,
          error: 'already_paid',
          message: 'سفارش پرداخت‌شده را نمی‌توان به عنوان درخواست جدید رد کرد.',
        };
      }

      if (normalizeOrderStatus(curStatus) === 'rejected') {
        return {
          ok: true,
          httpStatus: 200,
          duplicate: true,
          orderCode,
          status: 'rejected',
          stockReleased: Boolean(order.stockReleased),
          customerNotified: false,
        };
      }

      const transCheck = canTransitionOrderStatus(curStatus, 'rejected', {
        paymentStatus: curPaymentStatus,
      });
      if (!transCheck.ok) {
        return {
          ok: false,
          httpStatus: 409,
          error: 'invalid_order_transition',
          message: transCheck.reason || 'امکان رد این سفارش در وضعیت فعلی وجود ندارد.',
        };
      }

      const writes: Array<Record<string, unknown>> = [];
      const shouldReleaseStock = order.stockReserved === true && order.stockReleased !== true;

      if (shouldReleaseStock) {
        const itemIds = Array.isArray(order.itemIds) ? order.itemIds.map(String) : [];
        const variantRestores = new Map<string, { productId: string; variantId: string; qty: number }>();
        for (const itemId of itemIds) {
          const itRes = await deps.firestoreRestGet(`orderItems/${encodeURIComponent(itemId)}`, serverToken);
          if (itRes.status !== 200 || !itRes.data) continue;
          const productId = String(itRes.data.productId || '').trim();
          const variantId = String(itRes.data.variantId || '').trim();
          const qty = Math.max(1, Math.floor(Number(itRes.data.quantity || 1)));
          const k = `${productId}::${variantId}`;
          const prev = variantRestores.get(k);
          if (prev) prev.qty += qty;
          else variantRestores.set(k, { productId, variantId, qty });
        }

        const updatedStocksByProduct = new Map<string, Map<string, number>>();
        for (const item of variantRestores.values()) {
          const vRes = await deps.firestoreRestGetWithMeta(
            `products/${encodeURIComponent(item.productId)}/variants/${encodeURIComponent(item.variantId)}`,
            serverToken
          );
          if (vRes.status !== 200 || !vRes.data) continue;
          const nextStock = Math.max(0, Math.floor(Number(vRes.data.stock ?? 0))) + item.qty;
          if (!updatedStocksByProduct.has(item.productId)) {
            updatedStocksByProduct.set(item.productId, new Map());
          }
          updatedStocksByProduct.get(item.productId)!.set(item.variantId, nextStock);
          writes.push({
            update: {
              name: docName(deps, `products/${item.productId}/variants/${item.variantId}`),
              fields: deps.encodeFsFields({ stock: nextStock }),
            },
            updateMask: { fieldPaths: ['stock'] },
            updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
            ...(vRes.updateTime
              ? { currentDocument: { updateTime: vRes.updateTime } }
              : { currentDocument: { exists: true } }),
          });
        }

        for (const [pid, vStockMap] of updatedStocksByProduct.entries()) {
          const pRes = await deps.firestoreRestGetWithMeta(`products/${encodeURIComponent(pid)}`, serverToken);
          if (pRes.status !== 200 || !pRes.data) continue;
          const pData = pRes.data;
          if (Array.isArray(pData.variants) && pData.variants.length > 0) {
            const nextVariants = (pData.variants as Array<Record<string, unknown>>).map((v) => {
              const vid = String(v.variantId || '');
              return vStockMap.has(vid) ? { ...v, stock: vStockMap.get(vid)! } : v;
            });
            const nextTotal = nextVariants.reduce(
              (sum, v) => sum + (v.active !== false ? Number(v.stock || 0) : 0),
              0
            );
            writes.push({
              update: {
                name: docName(deps, `products/${pid}`),
                fields: deps.encodeFsFields({ variants: nextVariants, stock: nextTotal }),
              },
              updateMask: { fieldPaths: ['variants', 'stock'] },
              updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
              ...(pRes.updateTime
                ? { currentDocument: { updateTime: pRes.updateTime } }
                : { currentDocument: { exists: true } }),
            });
          } else if (vStockMap.has('DEFAULT')) {
            writes.push({
              update: {
                name: docName(deps, `products/${pid}`),
                fields: deps.encodeFsFields({ stock: vStockMap.get('DEFAULT')! }),
              },
              updateMask: { fieldPaths: ['stock'] },
              updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
              ...(pRes.updateTime
                ? { currentDocument: { updateTime: pRes.updateTime } }
                : { currentDocument: { exists: true } }),
            });
          }
        }
      }

      const now = new Date();
      const stockReleasedFinal = shouldReleaseStock ? true : Boolean(order.stockReleased);
      const orderPatchFields = {
        status: 'rejected',
        rejectedAt: deps.fsTimestamp(now),
        rejectReason: cleanReason,
        cancelReason: cleanReason,
        stockReleased: stockReleasedFinal,
        statusHistory: deps.appendOrderHistory(order.statusHistory, {
          type: 'order_rejected',
          from: curStatus,
          to: 'rejected',
          by: actorLabel,
          note: `درخواست رد شد: ${cleanReason}`,
        }),
      };

      writes.push({
        update: {
          name: docName(deps, `orders/${orderId}`),
          fields: deps.encodeFsFields(orderPatchFields),
        },
        updateMask: { fieldPaths: Object.keys(orderPatchFields) },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        ...(ordRes.updateTime
          ? { currentDocument: { updateTime: ordRes.updateTime } }
          : { currentDocument: { exists: true } }),
      });

      const trackKey = order.trackKey ? String(order.trackKey) : '';
      if (trackKey) {
        const trRes = await deps.firestoreRestGetWithMeta(`orderTrackers/${encodeURIComponent(trackKey)}`, serverToken);
        if (trRes.status === 200) {
          writes.push({
            update: {
              name: docName(deps, `orderTrackers/${trackKey}`),
              fields: deps.encodeFsFields({
                status: 'rejected',
                rejectReason: cleanReason,
                stockReleased: stockReleasedFinal,
              }),
            },
            updateMask: { fieldPaths: ['status', 'rejectReason', 'stockReleased'] },
            updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
            ...(trRes.updateTime
              ? { currentDocument: { updateTime: trRes.updateTime } }
              : { currentDocument: { exists: true } }),
          });
        }
      }

      const traceId = makeTraceId('rej');
      const commitRes = await deps.firestoreRestCommit(writes, serverToken, traceId);
      if (commitRes.ok) {
        const tg = deps.getTelegramConfig();
        const customerChatId = order.telegramChatId ? String(order.telegramChatId) : '';
        const storePhone = await deps.getPublicStorePhone();
        let customerNotified = false;

        if (tg.token && customerChatId) {
          const custEventId = `cust-rejected-${orderId}`;
          const existing = await deps.firestoreRestGet(
            `telegramLogs/${encodeURIComponent(custEventId)}`,
            serverToken
          );
          if (existing.status === 200) {
            customerNotified = true;
          } else {
            const sent = await tgSendText(
              tg.token,
              customerChatId,
              buildCustomerRequestRejectedMessage({
                orderCode,
                reason: cleanReason,
                storePhone,
              })
            );
            if (sent.ok) {
              customerNotified = true;
              await deps.createTelegramLogIdempotent(
                custEventId,
                'customer_order_rejected',
                serverToken,
                orderId,
                sent.messageId ? `sent:${sent.messageId}` : 'sent'
              );
            }
          }
        }

        if (tg.configured) {
          const adminEventId = `admin-rejected-${orderId}`;
          const existingAdmin = await deps.firestoreRestGet(
            `telegramLogs/${encodeURIComponent(adminEventId)}`,
            serverToken
          );
          if (existingAdmin.status !== 200) {
            const adminSent = await tgSendText(
              tg.token,
              tg.chatId,
              buildAdminOrderRejectedNote({
                orderCode,
                actorLabel,
                reason: cleanReason,
                customerNotified,
              })
            );
            if (adminSent.ok) {
              await deps.createTelegramLogIdempotent(
                adminEventId,
                'admin_order_rejected',
                serverToken,
                orderId,
                adminSent.messageId ? `sent:${adminSent.messageId}` : 'sent'
              );
            }
          }
        }

        return {
          ok: true,
          httpStatus: 200,
          orderCode,
          status: 'rejected',
          stockReleased: stockReleasedFinal,
          customerNotified,
        };
      }

      if (commitRes.conflict && attempt < 3) {
        continue;
      }

      const authCategory = classifyCommitFailure(commitRes);
      const sanitizedErrorMsg = sanitizeFirestoreErrorMsg(commitRes.error);
      if (!commitRes.conflict) {
        recordApprovalFailure({
          traceId,
          at: new Date().toISOString(),
          orderId,
          orderCode,
          databaseId: deps.databaseId,
          method: 'POST:commit',
          httpStatus: commitRes.status,
          errorStatus: commitRes.errorStatus || 'UNKNOWN',
          errorMessage: sanitizedErrorMsg,
          authCategory,
          writes: summarizeRawWrites(writes),
          issues: [],
        });
      }
      console.error(
        `[executeRejectOrderRequest] commit failed: trace=${traceId} db=${deps.databaseId} method=POST:commit order=${orderCode} http=${commitRes.status} status=${commitRes.errorStatus || 'UNKNOWN'} authCategory=${authCategory} paths=${summarizeWritePaths(writes).join(',')}${sanitizedErrorMsg ? ` msg=${JSON.stringify(sanitizedErrorMsg)}` : ''}`
      );

      return {
        ok: false,
        httpStatus: commitRes.conflict ? 409 : authCategory === 'FIRESTORE_RULES' ? 403 : 502,
        error: commitRes.conflict ? 'concurrent_stock_conflict' : 'order_reject_commit_failed',
        orderCode,
        message: `ثبت رد درخواست سفارش در پایگاه داده ناموفق بود${formatCommitFailureDetail(commitRes)} [پیگیری: ${traceId}].`,
      };
    }

    return { ok: false, httpStatus: 409, error: 'concurrent_stock_conflict', message: 'تضاد هم‌زمانی رخ داد.' };
  } finally {
    deps.inFlightOrderLocks.delete(orderId);
  }
}

export async function executeUpdateOrderStatus(
  deps: OrderWorkflowDeps,
  params: {
    orderId: string;
    nextStatus: string;
    carrier?: string;
    trackingCode?: string;
    reason?: string;
    actorLabel: string;
    serverToken: string;
  }
): Promise<{
  ok: boolean;
  httpStatus: number;
  error?: string;
  message?: string;
  status?: string;
}> {
  const { orderId, nextStatus, carrier, trackingCode, reason, actorLabel, serverToken } = params;

  if (nextStatus === 'rejected') {
    const rej = await executeRejectOrderRequest(deps, {
      orderId,
      reason: reason || 'رد درخواست توسط مدیریت',
      actorLabel,
      serverToken,
    });
    return {
      ok: rej.ok,
      httpStatus: rej.httpStatus,
      error: rej.error,
      message: rej.message,
      status: rej.status,
    };
  }

  if (nextStatus === 'awaiting_payment') {
    const app = await executeApproveOrderRequest(deps, {
      orderId,
      actorLabel,
      note: reason,
      serverToken,
    });
    return {
      ok: app.ok,
      httpStatus: app.httpStatus,
      error: app.error,
      message: app.message,
      status: app.status,
    };
  }

  if (deps.inFlightOrderLocks.has(orderId)) {
    return { ok: false, httpStatus: 409, error: 'order_busy', message: 'عملیات دیگری در حال انجام است.' };
  }

  deps.inFlightOrderLocks.add(orderId);
  try {
    const ordRes = await deps.firestoreRestGetWithMeta(
      `orders/${encodeURIComponent(orderId)}`,
      serverToken
    );
    if (ordRes.status !== 200 || !ordRes.data) {
      return { ok: false, httpStatus: 404, error: 'order_not_found', message: 'سفارش یافت نشد.' };
    }

    const order = ordRes.data;
    const curStatus = String(order.status || 'awaiting_admin_confirmation');
    const curPay = String(order.paymentStatus || 'unpaid');

    const check = canTransitionOrderStatus(curStatus, nextStatus, {
      paymentStatus: curPay,
    });
    if (!check.ok) {
      return {
        ok: false,
        httpStatus: 409,
        error: 'invalid_order_transition',
        message: check.reason || 'تغییر وضعیت مجاز نیست.',
      };
    }

    if (requiresPaidPaymentForStatus(nextStatus) && curPay !== 'paid') {
      return {
        ok: false,
        httpStatus: 409,
        error: 'payment_required',
        message: 'پیش از تأیید پرداخت، امکان تغییر به این وضعیت وجود ندارد.',
      };
    }

    const writes: Array<Record<string, unknown>> = [];
    const now = new Date();
    const isCanceling = isCancelledOrRejectedStatus(nextStatus);
    let stockReleased = Boolean(order.stockReleased);

    if (isCanceling && order.stockReserved === true && order.stockReleased !== true) {
      stockReleased = true;
      const itemIds = Array.isArray(order.itemIds) ? order.itemIds.map(String) : [];
      const variantRestores = new Map<string, { productId: string; variantId: string; qty: number }>();
      for (const itemId of itemIds) {
        const itRes = await deps.firestoreRestGet(`orderItems/${encodeURIComponent(itemId)}`, serverToken);
        if (itRes.status !== 200 || !itRes.data) continue;
        const pid = String(itRes.data.productId || '').trim();
        const vid = String(itRes.data.variantId || '').trim();
        const qty = Math.max(1, Math.floor(Number(itRes.data.quantity || 1)));
        const k = `${pid}::${vid}`;
        const prev = variantRestores.get(k);
        if (prev) prev.qty += qty;
        else variantRestores.set(k, { productId: pid, variantId: vid, qty });
      }
      const updatedStocksByProduct = new Map<string, Map<string, number>>();
      for (const r of variantRestores.values()) {
        const vRes = await deps.firestoreRestGetWithMeta(
          `products/${encodeURIComponent(r.productId)}/variants/${encodeURIComponent(r.variantId)}`,
          serverToken
        );
        if (vRes.status !== 200 || !vRes.data) continue;
        const nextStock = Math.max(0, Math.floor(Number(vRes.data.stock ?? 0))) + r.qty;
        if (!updatedStocksByProduct.has(r.productId)) updatedStocksByProduct.set(r.productId, new Map());
        updatedStocksByProduct.get(r.productId)!.set(r.variantId, nextStock);
        writes.push({
          update: {
            name: docName(deps, `products/${r.productId}/variants/${r.variantId}`),
            fields: deps.encodeFsFields({ stock: nextStock }),
          },
          updateMask: { fieldPaths: ['stock'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          ...(vRes.updateTime ? { currentDocument: { updateTime: vRes.updateTime } } : {}),
        });
      }
      for (const [pid, vStockMap] of updatedStocksByProduct.entries()) {
        const pRes = await deps.firestoreRestGetWithMeta(`products/${encodeURIComponent(pid)}`, serverToken);
        if (pRes.status !== 200 || !pRes.data) continue;
        const pData = pRes.data;
        if (Array.isArray(pData.variants) && pData.variants.length > 0) {
          const nextVariants = (pData.variants as Array<Record<string, unknown>>).map((v) => {
            const vid = String(v.variantId || '');
            return vStockMap.has(vid) ? { ...v, stock: vStockMap.get(vid)! } : v;
          });
          const nextTotal = nextVariants.reduce(
            (sum, v) => sum + (v.active !== false ? Number(v.stock || 0) : 0),
            0
          );
          writes.push({
            update: {
              name: docName(deps, `products/${pid}`),
              fields: deps.encodeFsFields({ variants: nextVariants, stock: nextTotal }),
            },
            updateMask: { fieldPaths: ['variants', 'stock'] },
            updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          });
        } else if (vStockMap.has('DEFAULT')) {
          writes.push({
            update: {
              name: docName(deps, `products/${pid}`),
              fields: deps.encodeFsFields({ stock: vStockMap.get('DEFAULT')! }),
            },
            updateMask: { fieldPaths: ['stock'] },
            updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          });
        }
      }
    }

    const patchFields: Record<string, unknown> = {
      status: nextStatus,
      stockReleased,
      statusHistory: deps.appendOrderHistory(order.statusHistory, {
        type: 'status',
        from: curStatus,
        to: nextStatus,
        by: actorLabel,
        note: reason?.trim() || `تغییر وضعیت سفارش به ${nextStatus}`,
      }),
    };
    if (carrier !== undefined && String(carrier).trim()) {
      patchFields.carrier = String(carrier).trim().slice(0, 80);
    }
    if (trackingCode !== undefined && String(trackingCode).trim()) {
      patchFields.trackingCode = String(trackingCode).trim().slice(0, 64);
    }
    if (nextStatus === 'cancelled' || nextStatus === 'canceled') {
      patchFields.canceledAt = deps.fsTimestamp(now);
      if (reason?.trim()) patchFields.cancelReason = reason.trim().slice(0, 500);
    }
    if (nextStatus === 'handed_to_carrier' && !order.handedToCarrierAt) {
      patchFields.handedToCarrierAt = deps.fsTimestamp(now);
    }

    writes.push({
      update: {
        name: docName(deps, `orders/${orderId}`),
        fields: deps.encodeFsFields(patchFields),
      },
      updateMask: { fieldPaths: Object.keys(patchFields) },
      updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      ...(ordRes.updateTime ? { currentDocument: { updateTime: ordRes.updateTime } } : {}),
    });

    const trackKey = order.trackKey ? String(order.trackKey) : '';
    if (trackKey) {
      const trRes = await deps.firestoreRestGetWithMeta(`orderTrackers/${encodeURIComponent(trackKey)}`, serverToken);
      if (trRes.status === 200) {
        const trackerPatch: Record<string, unknown> = {
          status: nextStatus,
          stockReleased,
        };
        if (patchFields.carrier) trackerPatch.carrier = patchFields.carrier;
        if (patchFields.trackingCode) trackerPatch.trackingCode = patchFields.trackingCode;
        if (patchFields.handedToCarrierAt) trackerPatch.handedToCarrierAt = patchFields.handedToCarrierAt;
        writes.push({
          update: {
            name: docName(deps, `orderTrackers/${trackKey}`),
            fields: deps.encodeFsFields(trackerPatch),
          },
          updateMask: { fieldPaths: Object.keys(trackerPatch) },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          ...(trRes.updateTime
            ? { currentDocument: { updateTime: trRes.updateTime } }
            : { currentDocument: { exists: true } }),
        });
      }
    }

    const traceId = makeTraceId('sts');
    const commitRes = await deps.firestoreRestCommit(writes, serverToken, traceId);
    if (!commitRes.ok) {
      const authCategory = classifyCommitFailure(commitRes);
      const sanitizedErrorMsg = sanitizeFirestoreErrorMsg(commitRes.error);
      if (!commitRes.conflict) {
        recordApprovalFailure({
          traceId,
          at: new Date().toISOString(),
          orderId,
          orderCode: String(order.orderCode || orderId),
          databaseId: deps.databaseId,
          method: 'POST:commit',
          httpStatus: commitRes.status,
          errorStatus: commitRes.errorStatus || 'UNKNOWN',
          errorMessage: sanitizedErrorMsg,
          authCategory,
          writes: summarizeRawWrites(writes),
          issues: [],
        });
      }
      console.error(
        `[executeUpdateOrderStatus] commit failed: trace=${traceId} db=${deps.databaseId} method=POST:commit orderId=${orderId} nextStatus=${nextStatus} http=${commitRes.status} status=${commitRes.errorStatus || 'UNKNOWN'} authCategory=${authCategory} paths=${summarizeWritePaths(writes).join(',')}${sanitizedErrorMsg ? ` msg=${JSON.stringify(sanitizedErrorMsg)}` : ''}`
      );
      return {
        ok: false,
        httpStatus: commitRes.conflict ? 409 : authCategory === 'FIRESTORE_RULES' ? 403 : 502,
        error: 'order_status_commit_failed',
        message: `ثبت تغییر وضعیت در پایگاه داده ناموفق بود${formatCommitFailureDetail(commitRes)} [پیگیری: ${traceId}].`,
      };
    }

    return { ok: true, httpStatus: 200, status: nextStatus };
  } finally {
    deps.inFlightOrderLocks.delete(orderId);
  }
}

export async function executeApprovePaymentRequest(
  deps: OrderWorkflowDeps,
  params: {
    orderId: string;
    paymentRef?: string;
    adminNote?: string;
    adminUid?: string;
    verificationMethod?: string;
    bankCreditVerified?: boolean;
    actorLabel: string;
    serverToken: string;
    allowDuplicateSuccess?: boolean;
  }
): Promise<{
  ok: boolean;
  httpStatus: number;
  duplicate?: boolean;
  error?: string;
  message?: string;
  orderId?: string;
  orderCode?: string;
  paymentStatus?: string;
  status?: string;
  paidAt?: string;
  shippingDeadlineAt?: string;
  verificationMethod?: string;
  paymentVerifiedByUid?: string;
  customerLinked?: boolean;
  customerNotified?: boolean;
  customerMessageId?: number | null;
  customerError?: string | null;
  adminNotified?: boolean;
  adminMessageId?: number | null;
}> {
  const { orderId, actorLabel, serverToken, allowDuplicateSuccess = false } = params;
  const adminNote = String(params.adminNote || '').trim().slice(0, 500);
  const adminUid = String(params.adminUid || '').trim();

  if (deps.inFlightOrderLocks.has(orderId)) {
    return {
      ok: false,
      httpStatus: 409,
      error: 'order_busy',
      message: 'عملیات دیگری روی این سفارش در حال انجام است.',
    };
  }

  deps.inFlightOrderLocks.add(orderId);
  try {
    const { status: ordStatus, data: order } = await deps.firestoreRestGet(
      `orders/${encodeURIComponent(orderId)}`,
      serverToken
    );
    if (ordStatus !== 200 || !order) {
      return { ok: false, httpStatus: 404, error: 'order_not_found', message: 'سفارش یافت نشد.' };
    }

    const orderCode = String(order.orderCode || orderId);
    const curStatus = String(order.status || 'awaiting_admin_confirmation');
    const curPaymentStatus = String(order.paymentStatus || 'unpaid');

    if (curPaymentStatus === 'paid' && allowDuplicateSuccess) {
      return {
        ok: true,
        httpStatus: 200,
        duplicate: true,
        orderId,
        orderCode,
        paymentStatus: 'paid',
        status: curStatus,
        customerLinked: Boolean(order.telegramChatId),
        message: 'پرداخت این سفارش قبلاً تأیید شده است.',
      };
    }

    // Check bank-credit verification policy BEFORE looking up/claiming ref
    const preCheck = validateAdminPaymentConfirmation({
      orderId,
      orderStatus: curStatus,
      currentPaymentStatus: curPaymentStatus,
      adminUid,
      bankCreditVerified: params.bankCreditVerified,
      verificationMethod: params.verificationMethod,
      paymentRef: params.paymentRef,
    });
    if (!preCheck.ok || !preCheck.normalizedRef || !preCheck.txRefHash || !preCheck.verificationMethod) {
      const conflictCodes = new Set(['already_paid', 'order_refunded', 'order_closed', 'order_approval_required', 'duplicate_payment_ref']);
      return {
        ok: false,
        httpStatus: preCheck.code && conflictCodes.has(preCheck.code) ? 409 : 400,
        error: preCheck.code || 'verification_required',
        orderCode,
        message: preCheck.messageFa || 'تأیید دستی واریز بانکی الزامی است.',
      };
    }

    // Check if another order has already claimed this bank transaction reference
    const existingClaim = await deps.firestoreRestGet(
      `paymentTransactionRefs/${encodeURIComponent(preCheck.txRefHash)}`,
      serverToken
    );
    if (existingClaim.status === 200 && existingClaim.data?.orderId && String(existingClaim.data.orderId) !== orderId) {
      return {
        ok: false,
        httpStatus: 409,
        error: 'duplicate_payment_ref',
        orderCode,
        message: `این شماره پیگیری بانکی قبلاً برای تأیید سفارش دیگری (${String(existingClaim.data.orderId)}) ثبت شده است.`,
      };
    }

    // Claim the normalized tx ref immutably first (prevents race-condition double confirmations!)
    const claimRes = await deps.firestoreRestCreate(
      `paymentTransactionRefs/${encodeURIComponent(preCheck.txRefHash)}`,
      {
        refHash: preCheck.txRefHash,
        orderId,
        orderCode,
        verifiedByUid: adminUid,
        verificationMethod: preCheck.verificationMethod,
        amountToman: Math.max(0, Math.round(Number(order.total || 0))),
      },
      serverToken,
      ['createdAt']
    );
    if (claimRes.duplicate) {
      return {
        ok: false,
        httpStatus: 409,
        error: 'duplicate_payment_ref',
        orderCode,
        message: 'این شماره پیگیری بانکی قبلاً برای سفارش دیگری استفاده شده است.',
      };
    }
    if (!claimRes.ok) {
      return {
        ok: false,
        httpStatus: 502,
        error: 'tx_ref_claim_failed',
        orderCode,
        message: `ثبت یکتای شماره پیگیری بانکی در Firestore ناموفق بود (کد ${claimRes.status}).`,
      };
    }

    const now = new Date();
    const paidAtIso = now.toISOString();
    const deadline = new Date(now.getTime() + deps.slaOverdueMs);
    const nextStatus = 'ready_for_shipping';
    const cleanActor = actorLabel.slice(0, 80);
    const paymentRef = preCheck.normalizedRef;

    const patchRes = await deps.firestoreRestPatch(
      `orders/${encodeURIComponent(orderId)}`,
      {
        paymentStatus: 'paid',
        status: nextStatus,
        paymentProvider: order.telegramChatId ? 'telegram_card_to_card' : 'manual_transfer',
        paymentRef,
        paymentVerificationMethod: preCheck.verificationMethod,
        paymentVerifiedByUid: adminUid,
        paymentBankCreditVerified: true,
        paymentTxRefHash: preCheck.txRefHash,
        paidAt: deps.fsTimestamp(now),
        shippingDeadlineAt: deps.fsTimestamp(deadline),
        paymentReviewedAt: deps.fsTimestamp(now),
        paymentReviewedBy: cleanActor,
        paymentAdminNote: adminNote,
        statusHistory: deps.appendOrderHistory(order.statusHistory, {
          type: 'payment_confirmed',
          from: curPaymentStatus,
          to: 'paid',
          by: `${cleanActor} [${adminUid.slice(0, 10)}]`,
          note: `تأیید واریز واقعی در حساب بانکی (روش: ${preCheck.verificationMethod} | مرجع: ${paymentRef})`,
        }),
      },
      serverToken,
      ['updatedAt']
    );

    if (!patchRes.ok) {
      return {
        ok: false,
        httpStatus: 502,
        error: 'order_update_failed',
        orderCode,
        message: `ثبت تأیید پرداخت در Firestore ناموفق بود (کد ${patchRes.status}).`,
      };
    }

    // Update linked paymentReceipt audit doc if present
    if (order.paymentProofId) {
      await deps.firestoreRestPatch(
        `paymentReceipts/${encodeURIComponent(String(order.paymentProofId))}`,
        {
          status: 'approved',
          bankCreditVerified: true,
          reviewedAt: deps.fsTimestamp(now),
          reviewedByUid: adminUid,
          reviewDecision: 'approved_after_bank_check',
          reviewNote: adminNote || `تأیید دستی واریز بانکی (مرجع: ${paymentRef})`,
        },
        serverToken,
        ['updatedAt']
      ).catch(() => {});
    }

    const trackKey = order.trackKey ? String(order.trackKey) : '';
    if (trackKey) {
      await deps.firestoreRestPatch(
        `orderTrackers/${encodeURIComponent(trackKey)}`,
        { paymentStatus: 'paid', status: nextStatus },
        serverToken,
        ['updatedAt']
      );
    }

    const tg = deps.getTelegramConfig();
    let customerNotified = false;
    let customerMessageId: number | null = null;
    let customerError: string | null = null;
    let adminNotified = false;
    let adminMessageId: number | null = null;

    const customerChatId = order.telegramChatId ? String(order.telegramChatId) : '';
    if (tg.token && customerChatId) {
      const custEventId = `cust-paid-${orderId}`;
      const existing = await deps.firestoreRestGet(`telegramLogs/${encodeURIComponent(custEventId)}`, serverToken);
      if (existing.status === 200) {
        customerNotified = true;
      } else {
        const sent = await tgSendText(
          tg.token,
          customerChatId,
          buildCustomerPaymentConfirmedMessage({ orderCode, paymentRef })
        );
        if (sent.ok) {
          customerNotified = true;
          customerMessageId = sent.messageId ?? null;
          await deps.createTelegramLogIdempotent(
            custEventId,
            'customer_payment_confirmed',
            serverToken,
            orderId,
            sent.messageId ? `sent:${sent.messageId}` : 'sent'
          );
        } else {
          customerError = sent.error || 'customer_notify_failed';
        }
      }
    }

    if (tg.configured) {
      const adminEventId = `payment_confirmed-${orderId}`;
      const existing = await deps.firestoreRestGet(`telegramLogs/${encodeURIComponent(adminEventId)}`, serverToken);
      if (existing.status === 200) {
        adminNotified = true;
      } else {
        const { caption, extra, imageUrls } = buildCaption({
          type: 'payment_confirmed',
          orderId,
          orderCode,
          total: Number(order.total || 0),
          paymentRef,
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
          await deps.createTelegramLogIdempotent(
            adminEventId,
            'payment_confirmed',
            serverToken,
            orderId,
            sent.messageId ? `sent:${sent.messageId}` : 'sent'
          );
        }
      }
    }

    return {
      ok: true,
      httpStatus: 200,
      orderId,
      orderCode,
      paymentStatus: 'paid',
      status: nextStatus,
      paidAt: paidAtIso,
      shippingDeadlineAt: deadline.toISOString(),
      customerLinked: Boolean(customerChatId),
      customerNotified,
      customerMessageId,
      customerError,
      adminNotified,
      adminMessageId,
    };
  } finally {
    deps.inFlightOrderLocks.delete(orderId);
  }
}

export async function executeRejectPaymentRequest(
  deps: OrderWorkflowDeps,
  params: {
    orderId: string;
    reason: string;
    actorLabel: string;
    serverToken: string;
    allowDuplicateSuccess?: boolean;
  }
): Promise<{
  ok: boolean;
  httpStatus: number;
  duplicate?: boolean;
  error?: string;
  message?: string;
  orderId?: string;
  orderCode?: string;
  status?: string;
  paymentStatus?: string;
  customerLinked?: boolean;
  customerNotified?: boolean;
  customerMessageId?: number | null;
  adminNotified?: boolean;
}> {
  const { orderId, actorLabel, serverToken, allowDuplicateSuccess = false } = params;
  const reason = String(params.reason || '').trim().slice(0, 500);

  if (reason.length < 3) {
    return {
      ok: false,
      httpStatus: 400,
      error: 'reason_required',
      message: 'لطفاً دلیل رد رسید را برای اطلاع مشتری وارد کنید (حداقل ۳ کاراکتر).',
    };
  }

  if (deps.inFlightOrderLocks.has(orderId)) {
    return {
      ok: false,
      httpStatus: 409,
      error: 'order_busy',
      message: 'عملیات دیگری روی این سفارش در حال انجام است.',
    };
  }

  deps.inFlightOrderLocks.add(orderId);
  try {
    const { status: ordStatus, data: order } = await deps.firestoreRestGet(
      `orders/${encodeURIComponent(orderId)}`,
      serverToken
    );
    if (ordStatus !== 200 || !order) {
      return { ok: false, httpStatus: 404, error: 'order_not_found', message: 'سفارش یافت نشد.' };
    }

    const orderCode = String(order.orderCode || orderId);
    const curStatus = String(order.status || 'awaiting_admin_confirmation');
    const curPaymentStatus = String(order.paymentStatus || 'unpaid');

    if (isCancelledOrRejectedStatus(curStatus)) {
      return {
        ok: false,
        httpStatus: 409,
        error: 'order_closed',
        orderCode,
        message: 'این سفارش رد، لغو یا منقضی شده است.',
      };
    }
    if (curPaymentStatus === 'paid') {
      return {
        ok: false,
        httpStatus: 409,
        error: 'already_paid',
        orderCode,
        message: 'سفارش پرداخت‌شده قابل رد رسید نیست.',
      };
    }
    if (
      allowDuplicateSuccess &&
      normalizeOrderStatus(curStatus) === 'payment_rejected' &&
      curPaymentStatus === 'rejected'
    ) {
      return {
        ok: true,
        httpStatus: 200,
        duplicate: true,
        orderId,
        orderCode,
        status: 'payment_rejected',
        paymentStatus: 'rejected',
        customerLinked: Boolean(order.telegramChatId),
        customerNotified: false,
        adminNotified: false,
        message: 'این رسید قبلاً رد شده است و سفارش در انتظار ارسال رسید جدید مشتری است.',
      };
    }

    const now = new Date();
    const cleanActor = actorLabel.slice(0, 80);
    const patchRes = await deps.firestoreRestPatch(
      `orders/${encodeURIComponent(orderId)}`,
      {
        status: 'payment_rejected',
        paymentStatus: 'rejected',
        paymentReviewedAt: deps.fsTimestamp(now),
        paymentReviewedBy: cleanActor,
        paymentAdminNote: reason,
        statusHistory: deps.appendOrderHistory(order.statusHistory, {
          type: 'payment',
          from: curPaymentStatus,
          to: 'payment_rejected',
          by: cleanActor,
          note: `رسید پرداخت رد شد: ${reason}`,
        }),
      },
      serverToken,
      ['updatedAt']
    );

    if (!patchRes.ok) {
      return {
        ok: false,
        httpStatus: 502,
        error: 'order_update_failed',
        orderCode,
        message: `ثبت رد رسید در Firestore ناموفق بود (کد ${patchRes.status}).`,
      };
    }

    if (order.paymentProofId) {
      await deps.firestoreRestPatch(
        `paymentReceipts/${encodeURIComponent(String(order.paymentProofId))}`,
        {
          status: 'rejected',
          bankCreditVerified: false,
          reviewedAt: deps.fsTimestamp(now),
          reviewDecision: 'rejected',
          reviewNote: reason,
        },
        serverToken,
        ['updatedAt']
      ).catch(() => {});
    }

    const trackKey = order.trackKey ? String(order.trackKey) : '';
    if (trackKey) {
      await deps.firestoreRestPatch(
        `orderTrackers/${encodeURIComponent(trackKey)}`,
        { status: 'payment_rejected', paymentStatus: 'rejected' },
        serverToken,
        ['updatedAt']
      );
    }

    const tg = deps.getTelegramConfig();
    const storePhone = await deps.getPublicStorePhone();
    let customerNotified = false;
    let customerMessageId: number | null = null;
    let adminNotified = false;

    const customerChatId = order.telegramChatId ? String(order.telegramChatId) : '';
    if (tg.token && customerChatId) {
      const sent = await tgSendText(
        tg.token,
        customerChatId,
        buildCustomerReceiptRejectedMessage({ orderCode, reason, storePhone })
      );
      if (sent.ok) {
        customerNotified = true;
        customerMessageId = sent.messageId ?? null;
        await deps.createTelegramLogIdempotent(
          `cust-reject-${orderId}-${Date.now()}`,
          'customer_receipt_rejected',
          serverToken,
          orderId,
          sent.messageId ? `sent:${sent.messageId}` : 'sent'
        );
      }
    }

    if (tg.configured) {
      const adminSent = await tgSendText(
        tg.token,
        tg.chatId,
        buildAdminReceiptRejectedMessage({
          orderCode,
          customerName: String(order.customerName || ''),
          reason,
        })
      );
      if (adminSent.ok) {
        adminNotified = true;
        await deps.createTelegramLogIdempotent(
          `admin-reject-${orderId}-${Date.now()}`,
          'receipt_rejected',
          serverToken,
          orderId,
          adminSent.messageId ? `sent:${adminSent.messageId}` : 'sent'
        );
      }
    }

    return {
      ok: true,
      httpStatus: 200,
      orderId,
      orderCode,
      status: 'payment_rejected',
      paymentStatus: 'rejected',
      customerLinked: Boolean(customerChatId),
      customerNotified,
      customerMessageId,
      adminNotified,
    };
  } finally {
    deps.inFlightOrderLocks.delete(orderId);
  }
}

export { allowsBankCardDispatch };
