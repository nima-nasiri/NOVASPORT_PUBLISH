import {
  doc,
  runTransaction,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import { db, assertActiveAdminFirebaseSession } from '@/lib/firebase';
import { normalizeOrderStatus } from '@/lib/brand';

const ORDERS_COL = 'orders';
const ITEMS_COL = 'orderItems';
const PRODUCTS_COL = 'products';
const VARIANTS_SUB = 'variants';
const TRACKERS_COL = 'orderTrackers';
const DISCOUNTS_COL = 'discountCodes';
const PAYMENT_RECEIPTS_COL = 'paymentReceipts';
const PAYMENT_TX_REFS_COL = 'paymentTransactionRefs';

export const ALLOWED_MANUAL_VERIFICATION_METHODS = Object.freeze([
  'manual_bank_account_check',
  'bank_statement_reconciliation',
]);

const ALLOWED_MANUAL_VERIFICATION_SET = new Set(ALLOWED_MANUAL_VERIFICATION_METHODS);

const PERSIAN_DIGIT_MAP = {
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
};

function normalizeTxRefClient(raw) {
  const ascii = String(raw || '').replace(/[۰-۹٠-٩]/g, (ch) => PERSIAN_DIGIT_MAP[ch] || ch);
  return ascii.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 128);
}

async function computeSha256HexClient(input) {
  const enc = new TextEncoder().encode(String(input || ''));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', enc);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export const UNPAID_BLOCKED_STATUSES = new Set([
  'ready_for_shipping',
  'preparing',
  'processing',
  'handed_to_carrier',
  'shipped',
  'in_transit',
  'shipping',
  'delivered',
]);

export const TERMINAL_ORDER_STATUSES = new Set([
  'delivered',
  'rejected',
  'cancelled',
  'canceled',
  'expired',
]);

/**
 * Authoritative order state-machine transition map shared by Client SDK transactions
 * and isolated rules/transaction tests (mirrors firestore.rules).
 */
export const ORDER_ALLOWED_TRANSITIONS = Object.freeze({
  awaiting_admin_confirmation: new Set(['awaiting_payment', 'rejected', 'cancelled']),
  new: new Set(['awaiting_payment', 'rejected', 'cancelled']),
  awaiting_payment: new Set([
    'payment_under_review',
    'paid',
    'ready_for_shipping',
    'payment_rejected',
    'cancelled',
    'expired',
  ]),
  payment_under_review: new Set([
    'paid',
    'ready_for_shipping',
    'payment_rejected',
    'cancelled',
  ]),
  payment_rejected: new Set([
    'payment_under_review',
    'awaiting_payment',
    'paid',
    'ready_for_shipping',
    'cancelled',
    'expired',
  ]),
  paid: new Set([
    'ready_for_shipping',
    'preparing',
    'processing',
    'handed_to_carrier',
    'shipped',
    'in_transit',
    'shipping',
    'delivered',
    'cancelled',
  ]),
  confirmed: new Set([
    'ready_for_shipping',
    'preparing',
    'processing',
    'handed_to_carrier',
    'shipped',
    'in_transit',
    'shipping',
    'delivered',
    'cancelled',
  ]),
  ready_for_shipping: new Set([
    'preparing',
    'processing',
    'handed_to_carrier',
    'shipped',
    'in_transit',
    'shipping',
    'delivered',
    'cancelled',
  ]),
  preparing: new Set([
    'ready_for_shipping',
    'handed_to_carrier',
    'shipped',
    'in_transit',
    'shipping',
    'delivered',
    'cancelled',
  ]),
  processing: new Set([
    'ready_for_shipping',
    'handed_to_carrier',
    'shipped',
    'in_transit',
    'shipping',
    'delivered',
    'cancelled',
  ]),
  handed_to_carrier: new Set(['in_transit', 'shipped', 'shipping', 'delivered']),
  shipped: new Set(['in_transit', 'shipping', 'delivered']),
  in_transit: new Set(['shipped', 'shipping', 'delivered']),
  shipping: new Set(['in_transit', 'shipped', 'delivered']),
  delivered: new Set([]),
  rejected: new Set([]),
  cancelled: new Set([]),
  canceled: new Set([]),
  expired: new Set([]),
});

export function canTransitionOrderStatus(fromStatus, toStatus, paymentStatus = 'unpaid') {
  const from = normalizeOrderStatus(fromStatus);
  const to = normalizeOrderStatus(toStatus);
  const pay = String(paymentStatus || 'unpaid').trim();

  if (!from || !to) {
    return { ok: false, error: 'وضعیت سفارش نامعتبر است.' };
  }
  if (UNPAID_BLOCKED_STATUSES.has(to) && pay !== 'paid') {
    return {
      ok: false,
      error: 'سفارش پرداخت‌نشده مجاز به انتقال به مرحله آماده‌سازی، ارسال یا تحویل نیست.',
    };
  }
  if (from === to) {
    return { ok: true };
  }
  const allowed = ORDER_ALLOWED_TRANSITIONS[from];
  if (!allowed || !allowed.has(to)) {
    return {
      ok: false,
      error: `تغییر وضعیت از «${from}» به «${to}» در چرخه سفارش مجاز نیست.`,
    };
  }
  return { ok: true };
}

function makeHistoryEntry(existing, { type, from, to, by = 'مدیر فروشگاه (پنل)', note = '' }) {
  // Keep total list length <= 25 to match firestore.rules isBoundedStatusHistory()
  const list = Array.isArray(existing) ? existing.slice(-24) : [];
  return [
    ...list,
    {
      at: new Date().toISOString(),
      by: String(by || 'مدیر فروشگاه (پنل)').slice(0, 80),
      type: String(type || 'status').slice(0, 40),
      from: String(from || '').slice(0, 40),
      to: String(to || '').slice(0, 40),
      note: String(note || '').trim().slice(0, 300),
    },
  ];
}

function assertValidId(id, label = 'شناسه') {
  const clean = String(id || '').trim();
  if (!clean || !/^[a-zA-Z0-9_-]{1,128}$/.test(clean)) {
    /** @type {Error & { code?: string }} */
    const err = new Error(`${label} نامعتبر است.`);
    err.code = 'invalid-argument';
    throw err;
  }
  return clean;
}

function buildError(code, message) {
  /** @type {Error & { code?: string }} */
  const err = new Error(message);
  err.code = code;
  return err;
}

function resolveSdk(deps = {}) {
  return {
    database: deps.database || db,
    docFn: deps.docFn || doc,
    runTransactionFn: deps.runTransactionFn || runTransaction,
    serverTimestampFn: deps.serverTimestampFn || serverTimestamp,
    timestampFromDateFn: deps.timestampFromDateFn || ((d) => Timestamp.fromDate(d)),
    authGuardFn: deps.authGuardFn || (deps.runTransactionFn ? null : assertActiveAdminFirebaseSession),
  };
}

async function ensureTxAdminAuth(authGuardFn) {
  if (typeof authGuardFn !== 'function') return null;
  return authGuardFn();
}

const RULES_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const RULES_ORDER_CODE_RE = /^[A-Z0-9-]{3,32}$/;
const RULES_TRACK_KEY_RE = /^[a-f0-9]{64}$/;
const RULES_VARIANT_REQUIRED = ['productId', 'variantId', 'size', 'color', 'sku', 'stock', 'active', 'updatedAt'];
const RULES_VARIANT_ALLOWED = new Set([...RULES_VARIANT_REQUIRED, 'lastOrderItemId']);
const RULES_VARIANT_PATCH_ALLOWED = new Set(['size', 'color', 'sku', 'stock', 'active', 'lastOrderItemId', 'updatedAt']);

const RULES_PRODUCT_REQUIRED = ['name', 'code', 'price', 'active', 'createdAt', 'updatedAt'];
const RULES_PRODUCT_ALLOWED = new Set([
  'name', 'code', 'price', 'salePrice', 'shortDescription', 'description',
  'images', 'imageAssets', 'categoryId', 'fabric', 'features', 'colors',
  'sizes', 'variants', 'stock', 'sizeStockEnabled', 'sizeChart', 'active',
  'deleted', 'deletedAt', 'isNew', 'isBestseller', 'createdAt', 'updatedAt',
]);
const RULES_PRODUCT_PATCH_ALLOWED = new Set([...RULES_PRODUCT_ALLOWED]);
RULES_PRODUCT_PATCH_ALLOWED.delete('createdAt');

const RULES_ORDER_REQUIRED = [
  'orderCode', 'clientRef', 'customerUid', 'trackKey', 'itemIds',
  'customerName', 'phone', 'address', 'status', 'paymentStatus',
  'shippingMethod', 'subtotal', 'total', 'stockReserved', 'stockReleased',
  'reservationMinutes', 'reservationExpiresAt', 'createdAt', 'updatedAt',
];
const RULES_ORDER_ALLOWED = new Set([
  'orderCode', 'clientRef', 'customerUid', 'trackKey', 'itemIds',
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
const RULES_ORDER_PATCH_ALLOWED = new Set([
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

const RULES_TRACKER_REQUIRED = [
  'trackKey', 'orderId', 'orderCode', 'status', 'paymentStatus',
  'shippingMethod', 'subtotal', 'total', 'createdAt', 'updatedAt',
];
const RULES_TRACKER_ALLOWED = new Set([
  'trackKey', 'orderId', 'orderCode', 'status', 'paymentStatus',
  'itemsSummary', 'items', 'shippingMethod', 'shippingCost',
  'carrier', 'trackingCode', 'handedToCarrierAt',
  'subtotal', 'discountAmount', 'total',
  'reservationExpiresAt', 'stockReleased', 'rejectReason', 'createdAt', 'updatedAt',
]);
const RULES_TRACKER_PATCH_ALLOWED = new Set([
  'status', 'paymentStatus', 'shippingMethod', 'shippingCost',
  'carrier', 'trackingCode', 'handedToCarrierAt', 'total',
  'reservationExpiresAt', 'stockReleased', 'rejectReason', 'updatedAt',
]);

const RULES_DISCOUNT_CODE_RE = /^[A-Z0-9_-]{2,40}$/;
const RULES_DISCOUNT_REQUIRED = ['code', 'percent', 'minTotal', 'active', 'usageLimit', 'usageCount', 'createdAt', 'updatedAt'];
const RULES_DISCOUNT_ALLOWED = new Set([
  'code', 'percent', 'minTotal', 'active', 'startAt', 'expiresAt',
  'usageLimit', 'usageCount', 'lastOrderId', 'createdAt', 'updatedAt',
]);
const RULES_DISCOUNT_PATCH_ALLOWED = new Set([
  'percent', 'minTotal', 'active', 'startAt', 'expiresAt',
  'usageLimit', 'usageCount', 'lastOrderId', 'updatedAt',
]);

const RULES_VALID_ORDER_STATUSES = new Set([
  'awaiting_admin_confirmation', 'rejected', 'awaiting_payment',
  'payment_under_review', 'payment_rejected', 'paid',
  'ready_for_shipping', 'expired',
  'new', 'confirmed', 'preparing', 'processing',
  'handed_to_carrier', 'shipped', 'in_transit', 'shipping',
  'delivered', 'canceled', 'cancelled',
]);
const RULES_VALID_PAY_STATUSES = new Set([
  'unpaid', 'receipt_received', 'under_review', 'pending_verification',
  'paid', 'rejected', 'failed', 'refunded',
]);

function isRuleTimestampLike(v) {
  return Boolean(
    v &&
      (typeof v?.toMillis === 'function' ||
        v instanceof Date ||
        typeof v?._methodName === 'string' ||
        (typeof v === 'object' && typeof v.seconds === 'number'))
  );
}

function isRuleOptStr(obj, key, maxLen) {
  if (!(key in obj)) return true;
  return typeof obj[key] === 'string' && obj[key].length <= maxLen;
}

function isRuleOptNonNegNum(obj, key) {
  if (!(key in obj)) return true;
  return typeof obj[key] === 'number' && Number.isFinite(obj[key]) && obj[key] >= 0;
}

function isRuleOptBool(obj, key) {
  return !(key in obj) || typeof obj[key] === 'boolean';
}

function isRuleOptTs(obj, key) {
  return !(key in obj) || obj[key] === null || isRuleTimestampLike(obj[key]);
}

/**
 * Pure read-only payload checker mirroring firestore.rules for all 4 writes inside approveOrderRequestTx.
 * Returns the exact failing write name/path and condition(s) when a payload mismatch exists.
 */
export function validateApproveWritesAgainstRules(preparedWrites = []) {
  /** @type {Array<{ writeName: string; path: string; issues: string[] }>} */
  const failures = [];

  for (const w of preparedWrites) {
    if (!w || typeof w !== 'object') continue;
    const before = w.before && typeof w.before === 'object' ? w.before : {};
    const patch = w.patch && typeof w.patch === 'object' ? w.patch : {};
    const merged = { ...before, ...patch };
    /** @type {string[]} */
    const issues = [];

    if (w.kind === 'variant') {
      const [_, pid, __, vid] = String(w.path || '').split('/');
      if (!RULES_ID_RE.test(pid || '') || !RULES_ID_RE.test(vid || '')) issues.push('invalid_id');
      for (const k of RULES_VARIANT_REQUIRED) if (!(k in merged) || merged[k] === undefined) issues.push(`missing:${k}`);
      for (const k of Object.keys(merged)) if (!RULES_VARIANT_ALLOWED.has(k)) issues.push(`extra:${k}`);
      for (const k of Object.keys(patch)) if (!RULES_VARIANT_PATCH_ALLOWED.has(k)) issues.push(`affectedKey:${k}`);
      if (merged.productId !== pid) issues.push('productId_mismatch');
      if (merged.variantId !== vid) issues.push('variantId_mismatch');
      if (typeof merged.size !== 'string' || merged.size.length > 32) issues.push('size');
      if (typeof merged.color !== 'string' || merged.color.length > 64) issues.push('color');
      if (typeof merged.sku !== 'string' || merged.sku.length < 1 || merged.sku.length > 96) issues.push('sku');
      if (typeof merged.stock !== 'number' || !Number.isInteger(merged.stock) || merged.stock < 0) issues.push('stock_must_be_nonneg_int');
      if (typeof merged.active !== 'boolean') issues.push('active_must_be_bool');
      if (!isRuleOptStr(merged, 'lastOrderItemId', 128)) issues.push('lastOrderItemId');
    } else if (w.kind === 'product') {
      const pid = String(w.path || '').split('/')[1] || '';
      if (!RULES_ID_RE.test(pid)) issues.push('invalid_id');
      for (const k of RULES_PRODUCT_REQUIRED) if (!(k in merged) || merged[k] === undefined) issues.push(`missing:${k}`);
      for (const k of Object.keys(merged)) if (!RULES_PRODUCT_ALLOWED.has(k)) issues.push(`extra:${k}`);
      for (const k of Object.keys(patch)) if (!RULES_PRODUCT_PATCH_ALLOWED.has(k)) issues.push(`affectedKey:${k}`);
      if (typeof merged.name !== 'string' || merged.name.length < 1 || merged.name.length > 160) issues.push('name');
      if (typeof merged.code !== 'string' || merged.code.length < 1 || merged.code.length > 64 || !RULES_ID_RE.test(merged.code)) issues.push('code');
      if (typeof merged.price !== 'number' || !Number.isFinite(merged.price) || merged.price < 0) issues.push('price');
      if (!isRuleOptNonNegNum(merged, 'salePrice')) issues.push('salePrice');
      if (!isRuleOptStr(merged, 'shortDescription', 400)) issues.push('shortDescription');
      if (!isRuleOptStr(merged, 'description', 4000)) issues.push('description');
      if ('categoryId' in merged && (typeof merged.categoryId !== 'string' || merged.categoryId.length > 128 || !/^[a-zA-Z0-9_-]*$/.test(merged.categoryId))) issues.push('categoryId');
      if (!isRuleOptStr(merged, 'fabric', 300)) issues.push('fabric');
      if (!isRuleOptNonNegNum(merged, 'stock')) issues.push('stock');
      if (!isRuleOptBool(merged, 'sizeStockEnabled')) issues.push('sizeStockEnabled');
      if (!isRuleOptBool(merged, 'deleted')) issues.push('deleted');
      if (!isRuleOptTs(merged, 'deletedAt')) issues.push('deletedAt');
      if (merged.deleted === true && merged.active === true) issues.push('deleted_and_active');
      if (typeof merged.active !== 'boolean') issues.push('active');
      if (!isRuleTimestampLike(before.createdAt)) issues.push('createdAt_must_be_timestamp');
      if ('sizeChart' in merged && (!merged.sizeChart || typeof merged.sizeChart !== 'object' || Array.isArray(merged.sizeChart) || Object.keys(merged.sizeChart).length > 10)) issues.push('sizeChart');
      if ('variants' in merged) {
        if (!Array.isArray(merged.variants) || merged.variants.length > 80) {
          issues.push('variants_size_gt_80');
        } else if (merged.variants.length > 0) {
          const v0 = merged.variants[0];
          const v0Keys = v0 && typeof v0 === 'object' ? Object.keys(v0) : [];
          const reqV = ['variantId', 'size', 'color', 'sku', 'stock', 'active'];
          if (!v0 || typeof v0 !== 'object' || !reqV.every((k) => k in v0) || !v0Keys.every((k) => reqV.includes(k))) {
            issues.push('variants[0]_keys');
          } else if (typeof v0.stock !== 'number' || !Number.isFinite(v0.stock) || v0.stock < 0 || typeof v0.active !== 'boolean') {
            issues.push('variants[0]_types');
          }
        }
      }
      if ('imageAssets' in merged && (!Array.isArray(merged.imageAssets) || merged.imageAssets.length > 12)) {
        issues.push('imageAssets_size_gt_12');
      }
    } else if (w.kind === 'order') {
      const oid = String(w.path || '').split('/')[1] || '';
      if (!RULES_ID_RE.test(oid)) issues.push('invalid_id');
      for (const k of RULES_ORDER_REQUIRED) if (!(k in merged) || merged[k] === undefined) issues.push(`missing:${k}`);
      for (const k of Object.keys(merged)) if (!RULES_ORDER_ALLOWED.has(k)) issues.push(`extra:${k}`);
      for (const k of Object.keys(patch)) if (!RULES_ORDER_PATCH_ALLOWED.has(k)) issues.push(`affectedKey:${k}`);
      if (typeof merged.orderCode !== 'string' || !RULES_ORDER_CODE_RE.test(merged.orderCode)) issues.push('orderCode');
      if (typeof merged.clientRef !== 'string' || merged.clientRef.length < 12 || !RULES_ID_RE.test(merged.clientRef)) issues.push('clientRef');
      if (!RULES_ID_RE.test(String(merged.customerUid || ''))) issues.push('customerUid');
      if (!RULES_TRACK_KEY_RE.test(String(merged.trackKey || ''))) issues.push('trackKey');
      if (!Array.isArray(merged.itemIds) || merged.itemIds.length < 1 || merged.itemIds.length > 5 || !RULES_ID_RE.test(String(merged.itemIds[0] || ''))) issues.push('itemIds');
      if (typeof merged.customerName !== 'string' || merged.customerName.length < 1 || merged.customerName.length > 120) issues.push('customerName');
      if (typeof merged.phone !== 'string' || merged.phone.length < 7 || merged.phone.length > 24) issues.push('phone');
      if (typeof merged.address !== 'string' || merged.address.length < 5 || merged.address.length > 600) issues.push('address');
      if (!isRuleOptStr(merged, 'postalCode', 20)) issues.push('postalCode');
      if (!RULES_VALID_ORDER_STATUSES.has(String(merged.status || ''))) issues.push('status');
      if (!RULES_VALID_PAY_STATUSES.has(String(merged.paymentStatus || ''))) issues.push('paymentStatus');
      if (!['post', 'tipax'].includes(String(merged.shippingMethod || ''))) issues.push('shippingMethod');
      if (typeof merged.subtotal !== 'number' || !Number.isFinite(merged.subtotal) || merged.subtotal < 0) issues.push('subtotal');
      if (typeof merged.total !== 'number' || !Number.isFinite(merged.total) || merged.total < 0) issues.push('total');
      if (!isRuleOptNonNegNum(merged, 'shippingCost')) issues.push('shippingCost');
      if (!isRuleOptNonNegNum(merged, 'discountAmount')) issues.push('discountAmount');
      if (!isRuleOptStr(merged, 'approvedBy', 80)) issues.push('approvedBy');
      if (typeof merged.stockReserved !== 'boolean') issues.push('stockReserved');
      if (typeof merged.stockReleased !== 'boolean') issues.push('stockReleased');
      if (typeof merged.reservationMinutes !== 'number' || !Number.isInteger(merged.reservationMinutes) || merged.reservationMinutes < 15 || merged.reservationMinutes > 1440) {
        issues.push('reservationMinutes_must_be_int_15_to_1440');
      }
      if (!isRuleTimestampLike(merged.reservationExpiresAt)) issues.push('reservationExpiresAt_must_be_timestamp');
      if (!isRuleTimestampLike(before.createdAt)) issues.push('createdAt_must_be_timestamp');
      if (!canTransitionOrderStatus(before.status, merged.status, before.paymentStatus).ok) issues.push('invalid_status_transition');
      if ('statusHistory' in merged) {
        if (!Array.isArray(merged.statusHistory) || merged.statusHistory.length > 25) {
          issues.push('statusHistory_size_gt_25');
        } else if (merged.statusHistory.length > 0) {
          const h0 = merged.statusHistory[0];
          const allowedH = new Set(['at', 'by', 'type', 'from', 'to', 'note']);
          if (!h0 || typeof h0 !== 'object' || Object.keys(h0).some((k) => !allowedH.has(k))) {
            issues.push('statusHistory[0]_keys');
          }
        }
      }
    } else if (w.kind === 'tracker') {
      const tk = String(w.path || '').split('/')[1] || '';
      if (!RULES_TRACK_KEY_RE.test(tk)) issues.push('invalid_trackKey');
      for (const k of RULES_TRACKER_REQUIRED) if (!(k in merged) || merged[k] === undefined) issues.push(`missing:${k}`);
      for (const k of Object.keys(merged)) if (!RULES_TRACKER_ALLOWED.has(k)) issues.push(`extra:${k}`);
      for (const k of Object.keys(patch)) if (!RULES_TRACKER_PATCH_ALLOWED.has(k)) issues.push(`affectedKey:${k}`);
      if (merged.trackKey !== tk) issues.push('trackKey_mismatch');
      if (!RULES_ID_RE.test(String(merged.orderId || ''))) issues.push('orderId');
      if (typeof merged.orderCode !== 'string' || !RULES_ORDER_CODE_RE.test(merged.orderCode)) issues.push('orderCode');
      if (!RULES_VALID_ORDER_STATUSES.has(String(merged.status || ''))) issues.push('status');
      if (!RULES_VALID_PAY_STATUSES.has(String(merged.paymentStatus || ''))) issues.push('paymentStatus');
      if (!['post', 'tipax'].includes(String(merged.shippingMethod || ''))) issues.push('shippingMethod');
      if (!isRuleOptNonNegNum(merged, 'shippingCost')) issues.push('shippingCost');
      if (!isRuleOptNonNegNum(merged, 'discountAmount')) issues.push('discountAmount');
      if (typeof merged.subtotal !== 'number' || !Number.isFinite(merged.subtotal) || merged.subtotal < 0) issues.push('subtotal');
      if (typeof merged.total !== 'number' || !Number.isFinite(merged.total) || merged.total < 0) issues.push('total');
      if (!isRuleOptTs(merged, 'reservationExpiresAt')) issues.push('reservationExpiresAt');
      if (!isRuleOptBool(merged, 'stockReleased')) issues.push('stockReleased');
      if (!isRuleTimestampLike(before.createdAt)) issues.push('createdAt_must_be_timestamp');
      if ('items' in merged) {
        if (!Array.isArray(merged.items) || merged.items.length > 5) {
          issues.push('items_size_gt_5');
        } else if (merged.items.length > 0) {
          const it0 = merged.items[0];
          const allowedIt = new Set(['productName', 'productCode', 'size', 'color', 'quantity']);
          if (!it0 || typeof it0 !== 'object' || Object.keys(it0).some((k) => !allowedIt.has(k))) {
            issues.push('items[0]_keys');
          }
        }
      }
    } else if (w.kind === 'discount') {
      const code = String(w.path || '').split('/')[1] || '';
      if (!RULES_DISCOUNT_CODE_RE.test(code)) issues.push('invalid_discount_code');
      for (const k of RULES_DISCOUNT_REQUIRED) if (!(k in merged) || merged[k] === undefined) issues.push(`missing:${k}`);
      for (const k of Object.keys(merged)) if (!RULES_DISCOUNT_ALLOWED.has(k)) issues.push(`extra:${k}`);
      for (const k of Object.keys(patch)) if (!RULES_DISCOUNT_PATCH_ALLOWED.has(k)) issues.push(`affectedKey:${k}`);
      if (merged.code !== code) issues.push('code_mismatch');
      if (typeof merged.percent !== 'number' || !Number.isFinite(merged.percent) || merged.percent < 1 || merged.percent > 90) issues.push('percent');
      if (typeof merged.minTotal !== 'number' || !Number.isFinite(merged.minTotal) || merged.minTotal < 0) issues.push('minTotal');
      if (typeof merged.active !== 'boolean') issues.push('active');
      if (!isRuleOptTs(merged, 'startAt')) issues.push('startAt');
      if (!isRuleOptTs(merged, 'expiresAt')) issues.push('expiresAt');
      if (typeof merged.usageLimit !== 'number' || !Number.isInteger(merged.usageLimit) || merged.usageLimit < 0) issues.push('usageLimit');
      if (typeof merged.usageCount !== 'number' || !Number.isInteger(merged.usageCount) || merged.usageCount < 0) issues.push('usageCount');
      if (!isRuleOptStr(merged, 'lastOrderId', 128)) issues.push('lastOrderId');
      if (!isRuleTimestampLike(before.createdAt)) issues.push('createdAt_must_be_timestamp');
    }

    if (issues.length > 0) {
      failures.push({ writeName: String(w.writeName || w.kind || w.path), path: String(w.path || ''), issues });
    }
  }

  return failures;
}

/**
 * Normalizes Firestore Client SDK permission/state errors into clear Persian messages.
 */
export function formatTxError(err, fallback = 'اجرای عملیات روی سفارش ناموفق بود.') {
  const code = String(err?.code || '').toLowerCase();
  const raw = String(err?.message || err || '');
  const op = String(err?.firestoreOp || '').trim();
  const path = String(err?.firestorePath || '').trim();
  const failingWriteName = String(err?.failingWriteName || '').trim();
  const failingCondition = String(err?.failingCondition || '').trim();
  const steps = Array.isArray(err?.firestoreSteps) ? err.firestoreSteps : [];
  const failWriteDetail = failingWriteName
    ? ` — نوشتن ردشده: ${failingWriteName}${failingCondition ? ` (شرط: ${failingCondition})` : ''}`
    : '';
  const stepDetail =
    !failWriteDetail && op && path
      ? ` — عملیات: ${op} | مسیر: ${path}`
      : '';
  const writeSteps = steps
    .filter((s) => s?.op === 'UPDATE' || s?.op === 'CREATE' || s?.op === 'DELETE')
    .map((s) => `${s.op} ${s.path}`);
  const txSummary =
    writeSteps.length > 0
      ? ` | عملیات‌های تراکنش: ${writeSteps.join(' , ')}`
      : steps.length > 0
        ? ` | مسیرهای خوانده‌شده: ${steps.map((s) => `${s.op} ${s.path}`).join(' , ')}`
        : '';

  if (code === 'permission-denied' || /permission[_ ]denied|missing or insufficient permissions/i.test(raw)) {
    return `خطای دسترسی Firestore (403 PERMISSION_DENIED)${failWriteDetail}${stepDetail}${txSummary}.`;
  }
  if (code === 'unauthenticated' || /unauthenticated/i.test(raw)) {
    return `نشست احراز هویت Firebase Auth معتبر نیست${stepDetail}. لطفاً دوباره وارد پنل مدیریت شوید.`;
  }
  if (code === 'aborted' || code === 'failed-precondition') {
    return raw && raw.length > 4 && !/^[a-z-]+$/.test(raw)
      ? raw
      : 'سفارش هم‌زمان توسط نشست دیگری تغییر کرده است. لطفاً صفحه را تازه‌سازی و دوباره تلاش کنید.';
  }
  return raw || fallback;
}

/**
 * Atomic Client SDK transaction: approves a pending order request, reserves stock
 * across products/{id}/variants/{vid} and products/{id}, updates orders/{id} and
 * orderTrackers/{trackKey} in a SINGLE Firestore runTransaction.
 */
export async function approveOrderRequestTx(orderId, opts = {}) {
  const cleanOrderId = assertValidId(orderId, 'شناسه سفارش');
  const note = String(opts.note || '').trim().slice(0, 400);
  const actorLabel = String(opts.actorLabel || 'مدیر فروشگاه (پنل)').slice(0, 80);
  const { database, docFn, runTransactionFn, serverTimestampFn, timestampFromDateFn, authGuardFn } = resolveSdk(opts);
  await ensureTxAdminAuth(authGuardFn);

  /** @type {Array<{ op: string; path: string }>} */
  const txSteps = [];
  /** @type {Array<{ kind: string; writeName: string; path: string; before: Record<string, any>; patch: Record<string, any> }>} */
  const preparedWrites = [];
  let lastStep = { op: 'GET', path: `${ORDERS_COL}/${cleanOrderId}` };
  const recordStep = (op, path) => {
    lastStep = { op, path };
    txSteps.push(lastStep);
  };

  try {
    return await runTransactionFn(database, async (tx) => {
      txSteps.length = 0;
      preparedWrites.length = 0;
      const orderRef = docFn(database, ORDERS_COL, cleanOrderId);
      recordStep('GET', `${ORDERS_COL}/${cleanOrderId}`);
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists()) {
        throw buildError('not-found', 'سفارش مورد نظر یافت نشد.');
      }

      const order = orderSnap.data() || {};
      const curStatus = normalizeOrderStatus(order.status);
      const curPay = String(order.paymentStatus || 'unpaid');
      const orderCode = String(order.orderCode || cleanOrderId);

      if (curStatus === 'awaiting_payment') {
        throw buildError('already-exists', `سفارش ${orderCode} قبلاً تأیید شده و در انتظار پرداخت است.`);
      }
      const transCheck = canTransitionOrderStatus(curStatus, 'awaiting_payment', curPay);
      if (!transCheck.ok) {
        throw buildError('failed-precondition', transCheck.error);
      }

      const itemIds = Array.isArray(order.itemIds)
        ? order.itemIds.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      if (itemIds.length === 0) {
        throw buildError('failed-precondition', 'اقلام سفارش ثبت نشده‌اند و امکان تأیید وجود ندارد.');
      }

      // 1) Read ALL orderItems, variants, products, and tracker BEFORE any write
      const items = [];
      for (const iid of itemIds) {
        recordStep('GET', `${ITEMS_COL}/${iid}`);
        const iSnap = await tx.get(docFn(database, ITEMS_COL, iid));
        if (!iSnap.exists()) {
          throw buildError('not-found', `آیتم سفارش (${iid}) یافت نشد.`);
        }
        items.push({ id: iid, ...(iSnap.data() || {}) });
      }

      const needsStockReserve = order.stockReserved !== true;
      const aggregatedVariantQty = new Map(); // `${productId}::${variantId}` -> { productId, variantId, qty, lastItemId, name, size, color }
      if (needsStockReserve) {
        for (const it of items) {
          const pid = String(it.productId || '').trim();
          const vid = String(it.variantId || '').trim();
          const qty = Math.max(1, Math.floor(Number(it.quantity || it.qty || 1)));
          if (!pid || !vid) {
            throw buildError('failed-precondition', `اطلاعات تنوع محصول برای «${it.productName || pid}» ناقص است.`);
          }
          const k = `${pid}::${vid}`;
          const prev = aggregatedVariantQty.get(k);
          if (prev) {
            prev.qty += qty;
            prev.lastItemId = it.id;
          } else {
            aggregatedVariantQty.set(k, {
              productId: pid,
              variantId: vid,
              qty,
              lastItemId: it.id,
              name: String(it.productName || pid),
              size: String(it.size || ''),
              color: String(it.color || ''),
            });
          }
        }
      }

      const variantSnaps = new Map();
      const productSnaps = new Map();
      const productIdsToRead = new Set([...aggregatedVariantQty.values()].map((x) => x.productId));

      for (const [k, entry] of aggregatedVariantQty.entries()) {
        const vPath = `${PRODUCTS_COL}/${entry.productId}/${VARIANTS_SUB}/${entry.variantId}`;
        const vRef = docFn(database, PRODUCTS_COL, entry.productId, VARIANTS_SUB, entry.variantId);
        recordStep('GET', vPath);
        const vSnap = await tx.get(vRef);
        if (!vSnap.exists()) {
          throw buildError(
            'not-found',
            `تنوع «${entry.name} / ${entry.size} ${entry.color}» در انبار یافت نشد.`
          );
        }
        const vData = vSnap.data() || {};
        const available = Math.max(0, Math.floor(Number(vData.stock || 0)));
        if (available < entry.qty) {
          throw buildError(
            'failed-precondition',
            `موجودی کافی برای «${entry.name} / ${entry.size} ${entry.color}» وجود ندارد (موجود: ${available}، درخواستی: ${entry.qty}).`
          );
        }
        variantSnaps.set(k, { ref: vRef, data: vData, available, nextStock: available - entry.qty, entry });
      }

      for (const pid of productIdsToRead) {
        const pPath = `${PRODUCTS_COL}/${pid}`;
        const pRef = docFn(database, PRODUCTS_COL, pid);
        recordStep('GET', pPath);
        const pSnap = await tx.get(pRef);
        if (!pSnap.exists()) {
          throw buildError('not-found', `محصول (${pid}) یافت نشد.`);
        }
        productSnaps.set(pid, { ref: pRef, data: pSnap.data() || {} });
      }

      const discountCode = String(order.discountCode || '').trim().toUpperCase();
      let discountRef = null;
      let discountSnap = null;
      if (needsStockReserve && discountCode && RULES_DISCOUNT_CODE_RE.test(discountCode)) {
        const dPath = `${DISCOUNTS_COL}/${discountCode}`;
        discountRef = docFn(database, DISCOUNTS_COL, discountCode);
        recordStep('GET', dPath);
        discountSnap = await tx.get(discountRef);
        if (discountSnap?.exists()) {
          const dData = discountSnap.data() || {};
          const usageLimit = Math.max(0, Math.floor(Number(dData.usageLimit || 0)));
          const usageCount = Math.max(0, Math.floor(Number(dData.usageCount || 0)));
          if (usageLimit > 0 && usageCount >= usageLimit) {
            throw buildError(
              'failed-precondition',
              `ظرفیت استفاده از کد تخفیف «${discountCode}» تکمیل شده است.`
            );
          }
        }
      }

      const trackKey = String(order.trackKey || '').trim();
      const trackerRef = trackKey && /^[a-f0-9]{64}$/.test(trackKey)
        ? docFn(database, TRACKERS_COL, trackKey)
        : null;
      if (trackerRef) {
        recordStep('GET', `${TRACKERS_COL}/${trackKey}`);
      }
      const trackerSnap = trackerRef ? await tx.get(trackerRef) : null;

      // 2) Compute reservation window & prepare ALL writes atomically
      const reservationMinutes = Math.max(15, Math.min(1440, Math.floor(Number(order.reservationMinutes || 60))));
      const reservationExpiresDate = new Date(Date.now() + reservationMinutes * 60 * 1000);
      const reservationExpiresAt = timestampFromDateFn(reservationExpiresDate);
      const nowTs = serverTimestampFn();

      const updatedStocksByProduct = new Map();
      for (const info of variantSnaps.values()) {
        const { ref, data: vData, nextStock, entry } = info;
        const vPath = `${PRODUCTS_COL}/${entry.productId}/${VARIANTS_SUB}/${entry.variantId}`;
        const vPatch = {
          stock: nextStock,
          lastOrderItemId: entry.lastItemId,
          updatedAt: nowTs,
        };
        preparedWrites.push({
          kind: 'variant',
          writeName: vPath,
          path: vPath,
          before: vData,
          patch: vPatch,
        });
        recordStep('UPDATE', vPath);
        tx.update(ref, vPatch);
        if (!updatedStocksByProduct.has(entry.productId)) {
          updatedStocksByProduct.set(entry.productId, new Map());
        }
        updatedStocksByProduct.get(entry.productId).set(entry.variantId, nextStock);
      }

      for (const [pid, stockMap] of updatedStocksByProduct.entries()) {
        const pInfo = productSnaps.get(pid);
        if (!pInfo) continue;
        const pData = pInfo.data;
        const pPath = `${PRODUCTS_COL}/${pid}`;
        if (Array.isArray(pData.variants) && pData.variants.length > 0) {
          const nextVariants = pData.variants.map((v) => {
            const vid = String(v?.variantId || '');
            return stockMap.has(vid)
              ? {
                  variantId: vid,
                  size: String(v.size || ''),
                  color: String(v.color || ''),
                  sku: String(v.sku || vid),
                  stock: Math.max(0, Math.floor(Number(stockMap.get(vid)))),
                  active: v.active !== false,
                }
              : {
                  variantId: vid,
                  size: String(v.size || ''),
                  color: String(v.color || ''),
                  sku: String(v.sku || vid),
                  stock: Math.max(0, Math.floor(Number(v.stock || 0))),
                  active: v.active !== false,
                };
          });
          const nextTotal = nextVariants.reduce(
            (sum, v) => sum + (v.active !== false ? v.stock : 0),
            0
          );
          const pPatch = {
            variants: nextVariants,
            stock: nextTotal,
            updatedAt: nowTs,
          };
          preparedWrites.push({
            kind: 'product',
            writeName: pPath,
            path: pPath,
            before: pData,
            patch: pPatch,
          });
          recordStep('UPDATE', pPath);
          tx.update(pInfo.ref, pPatch);
        } else if (stockMap.has('DEFAULT')) {
          const pPatch = {
            stock: Math.max(0, Math.floor(Number(stockMap.get('DEFAULT')))),
            updatedAt: nowTs,
          };
          preparedWrites.push({
            kind: 'product',
            writeName: pPath,
            path: pPath,
            before: pData,
            patch: pPatch,
          });
          recordStep('UPDATE', pPath);
          tx.update(pInfo.ref, pPatch);
        }
      }

      if (discountRef && discountSnap?.exists()) {
        const dData = discountSnap.data() || {};
        const dPath = `${DISCOUNTS_COL}/${discountCode}`;
        const nextUsageCount = Math.max(0, Math.floor(Number(dData.usageCount || 0))) + 1;
        const dPatch = {
          usageCount: nextUsageCount,
          lastOrderId: cleanOrderId,
          updatedAt: nowTs,
        };
        preparedWrites.push({
          kind: 'discount',
          writeName: dPath,
          path: dPath,
          before: dData,
          patch: dPatch,
        });
        recordStep('UPDATE', dPath);
        tx.update(discountRef, dPatch);
      }

      const nextHistory = makeHistoryEntry(order.statusHistory, {
        type: 'approve_request',
        from: curStatus,
        to: 'awaiting_payment',
        by: actorLabel,
        note: note || 'تأیید موجودی و صدور مهلت پرداخت از پنل مدیریت',
      });

      const orderPath = `${ORDERS_COL}/${cleanOrderId}`;
      const orderPatch = {
        status: 'awaiting_payment',
        paymentStatus: 'unpaid',
        stockReserved: true,
        stockReleased: false,
        reservationMinutes,
        reservationExpiresAt,
        approvedAt: nowTs,
        approvedBy: actorLabel,
        statusHistory: nextHistory,
        updatedAt: nowTs,
      };
      preparedWrites.push({
        kind: 'order',
        writeName: orderPath,
        path: orderPath,
        before: order,
        patch: orderPatch,
      });
      recordStep('UPDATE', orderPath);
      tx.update(orderRef, orderPatch);

      if (trackerRef && trackerSnap?.exists()) {
        const trackerPath = `${TRACKERS_COL}/${trackKey}`;
        const trackerPatch = {
          status: 'awaiting_payment',
          paymentStatus: 'unpaid',
          reservationExpiresAt,
          stockReleased: false,
          updatedAt: nowTs,
        };
        preparedWrites.push({
          kind: 'tracker',
          writeName: trackerPath,
          path: trackerPath,
          before: trackerSnap.data() || {},
          patch: trackerPatch,
        });
        recordStep('UPDATE', trackerPath);
        tx.update(trackerRef, trackerPatch);
      }

      return {
        ok: true,
        via: 'client-sdk-transaction',
        orderId: cleanOrderId,
        orderCode,
        status: 'awaiting_payment',
        paymentStatus: 'unpaid',
        reservationExpiresAt: reservationExpiresDate.toISOString(),
      };
    });
  } catch (err) {
    if (err && typeof err === 'object') {
      const target = /** @type {any} */ (err);
      const code = String(target.code || '').toLowerCase();
      const raw = String(target.message || '');
      const isPermDenied =
        code === 'permission-denied' || /permission[_ ]denied|missing or insufficient permissions/i.test(raw);
      if (isPermDenied && preparedWrites.length > 0) {
        const ruleFailures = validateApproveWritesAgainstRules(preparedWrites);
        if (ruleFailures.length > 0) {
          const first = ruleFailures[0];
          target.failingWriteName = ruleFailures.map((f) => f.writeName).join(' , ');
          target.failingCondition = ruleFailures
            .map((f) => `${f.writeName}: ${f.issues.join(', ')}`)
            .join(' | ');
          target.firestoreOp = 'UPDATE';
          target.firestorePath = first.path;
        } else {
          target.failingWriteName = preparedWrites.map((w) => w.writeName).join(' , ');
          target.failingCondition =
            'تمام ۴ نوشتن با بررسی محلی firestore.rules مطابقت داشتند؛ رد شدن از سمت قوانین فعال Cloud Firestore است (مثلاً ناهماهنگی قوانین مستقرشده روی دیتابیس اختصاصی یا شرط createdAt == existing().createdAt).';
          target.firestoreOp = lastStep.op;
          target.firestorePath = lastStep.path;
        }
      }
      if (!target.firestoreOp) target.firestoreOp = lastStep.op;
      if (!target.firestorePath) target.firestorePath = lastStep.path;
      if (!target.firestoreSteps) target.firestoreSteps = [...txSteps];
    }
    throw err;
  }
}

async function readStockRestorePlan(tx, database, docFn, order, itemIds) {
  const shouldRestore = order.stockReserved === true && order.stockReleased !== true && itemIds.length > 0;
  if (!shouldRestore) return { shouldRestore: false, variants: [], products: [] };

  const aggregated = new Map();
  for (const iid of itemIds) {
    const iSnap = await tx.get(docFn(database, ITEMS_COL, iid));
    if (!iSnap.exists()) continue;
    const it = iSnap.data() || {};
    const pid = String(it.productId || '').trim();
    const vid = String(it.variantId || '').trim();
    const qty = Math.max(1, Math.floor(Number(it.quantity || it.qty || 1)));
    if (!pid || !vid) continue;
    const k = `${pid}::${vid}`;
    const prev = aggregated.get(k);
    if (prev) prev.qty += qty;
    else aggregated.set(k, { productId: pid, variantId: vid, qty });
  }

  const variants = [];
  const productIds = new Set();
  for (const entry of aggregated.values()) {
    const vRef = docFn(database, PRODUCTS_COL, entry.productId, VARIANTS_SUB, entry.variantId);
    const vSnap = await tx.get(vRef);
    if (!vSnap.exists()) continue;
    const vData = vSnap.data() || {};
    const curStock = Math.max(0, Math.floor(Number(vData.stock || 0)));
    variants.push({
      ref: vRef,
      productId: entry.productId,
      variantId: entry.variantId,
      nextStock: curStock + entry.qty,
    });
    productIds.add(entry.productId);
  }

  const products = [];
  for (const pid of productIds) {
    const pRef = docFn(database, PRODUCTS_COL, pid);
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists()) continue;
    products.push({ ref: pRef, productId: pid, data: pSnap.data() || {} });
  }

  return { shouldRestore: variants.length > 0, variants, products };
}

function applyStockRestoreWrites(tx, restorePlan, nowTs) {
  if (!restorePlan?.shouldRestore) return;
  const byProduct = new Map();
  for (const v of restorePlan.variants) {
    tx.update(v.ref, {
      stock: v.nextStock,
      updatedAt: nowTs,
    });
    if (!byProduct.has(v.productId)) byProduct.set(v.productId, new Map());
    byProduct.get(v.productId).set(v.variantId, v.nextStock);
  }
  for (const p of restorePlan.products) {
    const stockMap = byProduct.get(p.productId);
    if (!stockMap) continue;
    const pData = p.data;
    if (Array.isArray(pData.variants) && pData.variants.length > 0) {
      const nextVariants = pData.variants.map((v) => {
        const vid = String(v?.variantId || '');
        const nextStock = stockMap.has(vid)
          ? stockMap.get(vid)
          : Math.max(0, Math.floor(Number(v.stock || 0)));
        return {
          variantId: vid,
          size: String(v.size || ''),
          color: String(v.color || ''),
          sku: String(v.sku || vid),
          stock: nextStock,
          active: v.active !== false,
        };
      });
      const nextTotal = nextVariants.reduce((sum, v) => sum + (v.active !== false ? v.stock : 0), 0);
      tx.update(p.ref, { variants: nextVariants, stock: nextTotal, updatedAt: nowTs });
    } else if (stockMap.has('DEFAULT')) {
      tx.update(p.ref, { stock: stockMap.get('DEFAULT'), updatedAt: nowTs });
    }
  }
}

/**
 * Atomic Client SDK transaction: rejects a pending order request and restores reserved stock if any.
 */
export async function rejectOrderRequestTx(orderId, opts = {}) {
  const cleanOrderId = assertValidId(orderId, 'شناسه سفارش');
  const reason = String(opts.reason || 'عدم موجودی سایز درخواستی').trim().slice(0, 500);
  const actorLabel = String(opts.actorLabel || 'مدیر فروشگاه (پنل)').slice(0, 80);
  const { database, docFn, runTransactionFn, serverTimestampFn, authGuardFn } = resolveSdk(opts);
  await ensureTxAdminAuth(authGuardFn);

  return runTransactionFn(database, async (tx) => {
    const orderRef = docFn(database, ORDERS_COL, cleanOrderId);
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists()) {
      throw buildError('not-found', 'سفارش مورد نظر یافت نشد.');
    }

    const order = orderSnap.data() || {};
    const curStatus = normalizeOrderStatus(order.status);
    const curPay = String(order.paymentStatus || 'unpaid');
    const orderCode = String(order.orderCode || cleanOrderId);

    const transCheck = canTransitionOrderStatus(curStatus, 'rejected', curPay);
    if (!transCheck.ok) {
      throw buildError('failed-precondition', transCheck.error);
    }

    const itemIds = Array.isArray(order.itemIds) ? order.itemIds.map(String).filter(Boolean) : [];
    const restorePlan = await readStockRestorePlan(tx, database, docFn, order, itemIds);
    const trackKey = String(order.trackKey || '').trim();
    const trackerRef = trackKey && /^[a-f0-9]{64}$/.test(trackKey)
      ? docFn(database, TRACKERS_COL, trackKey)
      : null;
    const trackerSnap = trackerRef ? await tx.get(trackerRef) : null;

    const nowTs = serverTimestampFn();
    applyStockRestoreWrites(tx, restorePlan, nowTs);

    const orderPatch = {
      status: 'rejected',
      rejectReason: reason,
      rejectedAt: nowTs,
      statusHistory: makeHistoryEntry(order.statusHistory, {
        type: 'reject_request',
        from: curStatus,
        to: 'rejected',
        by: actorLabel,
        note: reason,
      }),
      updatedAt: nowTs,
    };
    if (restorePlan.shouldRestore) {
      orderPatch.stockReleased = true;
      orderPatch.stockReleasedAt = nowTs;
    }
    tx.update(orderRef, orderPatch);

    if (trackerRef && trackerSnap?.exists()) {
      const trPatch = {
        status: 'rejected',
        rejectReason: reason,
        updatedAt: nowTs,
      };
      if (restorePlan.shouldRestore) trPatch.stockReleased = true;
      tx.update(trackerRef, trPatch);
    }

    return {
      ok: true,
      via: 'client-sdk-transaction',
      orderId: cleanOrderId,
      orderCode,
      status: 'rejected',
      released: restorePlan.shouldRestore,
    };
  });
}

/**
 * Atomic Client SDK transaction: confirms payment ONLY after explicit manual bank-credit verification.
 * Atomically claims paymentTransactionRefs/{txRefHash}, updates orders/{orderId},
 * syncs orderTrackers/{trackKey}, and marks linked paymentReceipts/{paymentProofId} approved.
 */
export async function approvePaymentTx(orderId, opts = {}) {
  const cleanOrderId = assertValidId(orderId, 'شناسه سفارش');
  const rawPaymentRef = String(opts.paymentRef || '').trim().slice(0, 128);
  const paymentRefNormalized = normalizeTxRefClient(rawPaymentRef);
  const verificationMethod = String(opts.verificationMethod || '').trim();
  const bankCreditVerified = opts.bankCreditVerified === true;
  const note = String(opts.note || opts.adminNote || '').trim().slice(0, 500);
  const actorLabel = String(opts.actorLabel || 'مدیر فروشگاه (پنل)').slice(0, 80);

  if (!bankCreditVerified) {
    throw buildError(
      'failed-precondition',
      'تأیید پرداخت بدون بررسی و تأیید واقعی واریز در حساب بانکی فروشگاه مجاز نیست. تصویر رسید یا OCR اثبات پرداخت نیست.'
    );
  }
  if (!ALLOWED_MANUAL_VERIFICATION_SET.has(verificationMethod)) {
    throw buildError(
      'invalid-argument',
      'روش تأیید پرداخت نامعتبر است. فقط بررسی دستی حساب بانکی یا تطبیق صورت‌حساب بانکی مجاز است.'
    );
  }
  if (paymentRefNormalized.length < 4) {
    throw buildError(
      'invalid-argument',
      'برای تأیید پرداخت، وارد کردن شماره پیگیری/ارجاع بانکی معتبر (حداقل ۴ کاراکتر) الزامی است.'
    );
  }

  const { database, docFn, runTransactionFn, serverTimestampFn, timestampFromDateFn, authGuardFn } = resolveSdk(opts);
  const authRes = await ensureTxAdminAuth(authGuardFn);
  const adminUid = String(authRes?.uid || opts.adminUid || '').trim();
  if (!RULES_ID_RE.test(adminUid)) {
    throw buildError(
      'unauthenticated',
      'شناسه مدیر (UID) در نشست Firebase Auth معتبر نیست. لطفاً دوباره وارد پنل مدیریت شوید.'
    );
  }

  const txRefHash =
    typeof opts.txRefHash === 'string' && RULES_TRACK_KEY_RE.test(opts.txRefHash)
      ? opts.txRefHash
      : await computeSha256HexClient(paymentRefNormalized);

  return runTransactionFn(database, async (tx) => {
    const orderRef = docFn(database, ORDERS_COL, cleanOrderId);
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists()) {
      throw buildError('not-found', 'سفارش مورد نظر یافت نشد.');
    }

    const order = orderSnap.data() || {};
    const curStatus = normalizeOrderStatus(order.status);
    const curPay = String(order.paymentStatus || 'unpaid');
    const orderCode = String(order.orderCode || cleanOrderId);

    if (curPay === 'paid') {
      throw buildError('already-exists', `پرداخت سفارش ${orderCode} قبلاً تأیید شده است.`);
    }
    if (curStatus === 'awaiting_admin_confirmation') {
      throw buildError('failed-precondition', 'ابتدا باید موجودی سفارش تأیید شود.');
    }
    const transCheck = canTransitionOrderStatus(curStatus, 'ready_for_shipping', 'paid');
    if (!transCheck.ok) {
      throw buildError('failed-precondition', transCheck.error);
    }

    // Read unique txRef claim & tracker & linked receipt proof BEFORE any writes
    const txRefClaimRef = docFn(database, PAYMENT_TX_REFS_COL, txRefHash);
    const txRefClaimSnap = await tx.get(txRefClaimRef);
    if (txRefClaimSnap.exists()) {
      const existingClaim = txRefClaimSnap.data() || {};
      if (String(existingClaim.orderId || '') !== cleanOrderId) {
        throw buildError(
          'already-exists',
          `این شماره پیگیری بانکی قبلاً برای سفارش ${existingClaim.orderCode || existingClaim.orderId || 'دیگری'} ثبت شده است.`
        );
      }
    }

    const trackKey = String(order.trackKey || '').trim();
    const trackerRef = trackKey && RULES_TRACK_KEY_RE.test(trackKey)
      ? docFn(database, TRACKERS_COL, trackKey)
      : null;
    const trackerSnap = trackerRef ? await tx.get(trackerRef) : null;

    const paymentProofId = String(order.paymentProofId || '').trim();
    const receiptRef = paymentProofId && RULES_ID_RE.test(paymentProofId)
      ? docFn(database, PAYMENT_RECEIPTS_COL, paymentProofId)
      : null;
    const receiptSnap = receiptRef ? await tx.get(receiptRef) : null;

    const nowTs = serverTimestampFn();
    const deadlineAt = timestampFromDateFn(new Date(Date.now() + 24 * 60 * 60 * 1000));
    const amountToman = Math.max(0, Math.round(Number(order.total || 0)));

    if (!txRefClaimSnap.exists()) {
      tx.set(txRefClaimRef, {
        refHash: txRefHash,
        orderId: cleanOrderId,
        orderCode: orderCode.slice(0, 32),
        verifiedByUid: adminUid,
        verificationMethod,
        amountToman,
        createdAt: nowTs,
      });
    }

    const methodLabel =
      verificationMethod === 'bank_statement_reconciliation'
        ? 'تطبیق صورت‌حساب بانکی'
        : 'بررسی دستی حساب بانکی';

    tx.update(orderRef, {
      status: 'ready_for_shipping',
      paymentStatus: 'paid',
      paymentProvider: String(order.paymentProvider || 'card_to_card'),
      paymentRef: paymentRefNormalized,
      paymentVerificationMethod: verificationMethod,
      paymentVerifiedByUid: adminUid,
      paymentBankCreditVerified: true,
      paymentTxRefHash: txRefHash,
      paidAt: nowTs,
      paymentReviewedAt: nowTs,
      paymentReviewedBy: actorLabel,
      ...(note ? { paymentAdminNote: note } : {}),
      shippingDeadlineAt: deadlineAt,
      statusHistory: makeHistoryEntry(order.statusHistory, {
        type: 'payment_confirmed',
        from: curStatus,
        to: 'ready_for_shipping',
        by: actorLabel,
        note: note || `تأیید واریز واقعی (${methodLabel} | مرجع: ${paymentRefNormalized} | UID: ${adminUid})`,
      }),
      updatedAt: nowTs,
    });

    if (trackerRef && trackerSnap?.exists()) {
      tx.update(trackerRef, {
        status: 'ready_for_shipping',
        paymentStatus: 'paid',
        updatedAt: nowTs,
      });
    }

    if (receiptRef && receiptSnap?.exists()) {
      tx.update(receiptRef, {
        status: 'approved',
        bankCreditVerified: true,
        reviewedAt: nowTs,
        reviewedByUid: adminUid,
        reviewDecision: 'approved_after_bank_check',
        reviewNote: note || `تأیید دستی واریز بانکی (${paymentRefNormalized})`.slice(0, 500),
        updatedAt: nowTs,
      });
    }

    return {
      ok: true,
      via: 'client-sdk-transaction',
      orderId: cleanOrderId,
      orderCode,
      status: 'ready_for_shipping',
      paymentStatus: 'paid',
      paymentRef: paymentRefNormalized,
      paymentVerificationMethod: verificationMethod,
      paymentVerifiedByUid: adminUid,
      paymentBankCreditVerified: true,
      paymentTxRefHash: txRefHash,
    };
  });
}

/**
 * Atomic Client SDK transaction: rejects submitted payment receipt and marks linked paymentReceipt rejected.
 */
export async function rejectPaymentTx(orderId, opts = {}) {
  const cleanOrderId = assertValidId(orderId, 'شناسه سفارش');
  const reason = String(opts.reason || 'رسید نامعتبر یا با مبلغ سفارش مطابقت ندارد.').trim().slice(0, 500);
  const actorLabel = String(opts.actorLabel || 'مدیر فروشگاه (پنل)').slice(0, 80);
  const { database, docFn, runTransactionFn, serverTimestampFn, authGuardFn } = resolveSdk(opts);
  const authRes = await ensureTxAdminAuth(authGuardFn);
  const adminUid = String(authRes?.uid || opts.adminUid || '').trim();

  return runTransactionFn(database, async (tx) => {
    const orderRef = docFn(database, ORDERS_COL, cleanOrderId);
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists()) {
      throw buildError('not-found', 'سفارش مورد نظر یافت نشد.');
    }
    const order = orderSnap.data() || {};
    const curStatus = normalizeOrderStatus(order.status);
    const curPay = String(order.paymentStatus || 'unpaid');
    const orderCode = String(order.orderCode || cleanOrderId);

    if (curPay === 'paid') {
      throw buildError('failed-precondition', 'سفارش پرداخت‌شده قابل رد رسید نیست.');
    }
    const transCheck = canTransitionOrderStatus(curStatus, 'payment_rejected', 'rejected');
    if (!transCheck.ok) {
      throw buildError('failed-precondition', transCheck.error);
    }

    const trackKey = String(order.trackKey || '').trim();
    const trackerRef = trackKey && RULES_TRACK_KEY_RE.test(trackKey)
      ? docFn(database, TRACKERS_COL, trackKey)
      : null;
    const trackerSnap = trackerRef ? await tx.get(trackerRef) : null;

    const paymentProofId = String(order.paymentProofId || '').trim();
    const receiptRef = paymentProofId && RULES_ID_RE.test(paymentProofId)
      ? docFn(database, PAYMENT_RECEIPTS_COL, paymentProofId)
      : null;
    const receiptSnap = receiptRef ? await tx.get(receiptRef) : null;

    const nowTs = serverTimestampFn();
    tx.update(orderRef, {
      status: 'payment_rejected',
      paymentStatus: 'rejected',
      paymentReviewedAt: nowTs,
      paymentReviewedBy: actorLabel,
      paymentAdminNote: reason,
      rejectReason: reason,
      statusHistory: makeHistoryEntry(order.statusHistory, {
        type: 'payment_rejected',
        from: curStatus,
        to: 'payment_rejected',
        by: actorLabel,
        note: reason,
      }),
      updatedAt: nowTs,
    });

    if (trackerRef && trackerSnap?.exists()) {
      tx.update(trackerRef, {
        status: 'payment_rejected',
        paymentStatus: 'rejected',
        rejectReason: reason,
        updatedAt: nowTs,
      });
    }

    if (receiptRef && receiptSnap?.exists()) {
      tx.update(receiptRef, {
        status: 'rejected',
        bankCreditVerified: false,
        reviewedAt: nowTs,
        ...(RULES_ID_RE.test(adminUid) ? { reviewedByUid: adminUid } : {}),
        reviewDecision: 'rejected_by_admin',
        reviewNote: reason,
        updatedAt: nowTs,
      });
    }

    return {
      ok: true,
      via: 'client-sdk-transaction',
      orderId: cleanOrderId,
      orderCode,
      status: 'payment_rejected',
      paymentStatus: 'rejected',
    };
  });
}

/**
 * Atomic Client SDK transaction: updates fulfillment/shipping/cancellation status with
 * strict state-machine enforcement and automatic stock restoration on cancellation/expiry.
 */
export async function updateOrderStatusTx(orderId, opts = {}) {
  const cleanOrderId = assertValidId(orderId, 'شناسه سفارش');
  const nextStatus = normalizeOrderStatus(opts.status || opts.nextStatus);
  const carrier = opts.carrier !== undefined ? String(opts.carrier || '').trim().slice(0, 100) : undefined;
  const trackingCode = opts.trackingCode !== undefined ? String(opts.trackingCode || '').trim().slice(0, 100) : undefined;
  const reason = String(opts.reason || '').trim().slice(0, 500);
  const actorLabel = String(opts.actorLabel || 'مدیر فروشگاه (پنل)').slice(0, 80);
  const { database, docFn, runTransactionFn, serverTimestampFn, authGuardFn } = resolveSdk(opts);
  await ensureTxAdminAuth(authGuardFn);

  return runTransactionFn(database, async (tx) => {
    const orderRef = docFn(database, ORDERS_COL, cleanOrderId);
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists()) {
      throw buildError('not-found', 'سفارش مورد نظر یافت نشد.');
    }
    const order = orderSnap.data() || {};
    const curStatus = normalizeOrderStatus(order.status);
    const curPay = String(order.paymentStatus || 'unpaid');
    const orderCode = String(order.orderCode || cleanOrderId);

    const transCheck = canTransitionOrderStatus(curStatus, nextStatus, curPay);
    if (!transCheck.ok) {
      throw buildError('failed-precondition', transCheck.error);
    }

    const effectiveCarrier = carrier !== undefined ? carrier : String(order.carrier || '').trim();
    const effectiveTracking = trackingCode !== undefined ? trackingCode : String(order.trackingCode || '').trim();
    if (nextStatus === 'handed_to_carrier' && (!effectiveCarrier || effectiveTracking.length < 6)) {
      throw buildError(
        'invalid-argument',
        'برای ثبت تحویل به شرکت حمل، وارد کردن نام شرکت حمل و کد رهگیری معتبر (حداقل ۶ کاراکتر) الزامی است.'
      );
    }

    const isReleaseStatus = nextStatus === 'cancelled' || nextStatus === 'expired' || nextStatus === 'rejected';
    const itemIds = Array.isArray(order.itemIds) ? order.itemIds.map(String).filter(Boolean) : [];
    const restorePlan = isReleaseStatus
      ? await readStockRestorePlan(tx, database, docFn, order, itemIds)
      : { shouldRestore: false, variants: [], products: [] };

    const trackKey = String(order.trackKey || '').trim();
    const trackerRef = trackKey && /^[a-f0-9]{64}$/.test(trackKey)
      ? docFn(database, TRACKERS_COL, trackKey)
      : null;
    const trackerSnap = trackerRef ? await tx.get(trackerRef) : null;

    const nowTs = serverTimestampFn();
    if (isReleaseStatus) {
      applyStockRestoreWrites(tx, restorePlan, nowTs);
    }

    const orderPatch = {
      status: nextStatus,
      statusHistory: makeHistoryEntry(order.statusHistory, {
        type: nextStatus === 'handed_to_carrier' ? 'shipped' : isReleaseStatus ? 'cancelled' : 'status',
        from: curStatus,
        to: nextStatus,
        by: actorLabel,
        note: reason || (nextStatus === 'handed_to_carrier' ? `تحویل به ${effectiveCarrier} — کد رهگیری: ${effectiveTracking}` : ''),
      }),
      updatedAt: nowTs,
    };
    const trackerPatch = {
      status: nextStatus,
      updatedAt: nowTs,
    };

    if (carrier !== undefined) {
      orderPatch.carrier = effectiveCarrier;
      trackerPatch.carrier = effectiveCarrier;
    }
    if (trackingCode !== undefined) {
      orderPatch.trackingCode = effectiveTracking;
      trackerPatch.trackingCode = effectiveTracking;
    }
    if (nextStatus === 'handed_to_carrier') {
      orderPatch.handedToCarrierAt = nowTs;
      trackerPatch.handedToCarrierAt = nowTs;
    }
    if (isReleaseStatus) {
      if (nextStatus === 'cancelled' || nextStatus === 'expired') {
        orderPatch.canceledAt = nowTs;
        orderPatch.cancelReason = reason || (nextStatus === 'expired' ? 'پایان مهلت رزرو' : 'لغو توسط مدیر فروشگاه');
      }
      if (restorePlan.shouldRestore) {
        orderPatch.stockReleased = true;
        orderPatch.stockReleasedAt = nowTs;
        trackerPatch.stockReleased = true;
      }
    }

    tx.update(orderRef, orderPatch);
    if (trackerRef && trackerSnap?.exists()) {
      tx.update(trackerRef, trackerPatch);
    }

    return {
      ok: true,
      via: 'client-sdk-transaction',
      orderId: cleanOrderId,
      orderCode,
      status: nextStatus,
      carrier: effectiveCarrier,
      trackingCode: effectiveTracking,
      released: restorePlan.shouldRestore,
    };
  });
}
