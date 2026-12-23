import {
  collection,
  doc,
  getDoc,
  getDocs,
  updateDoc,
  query,
  limit,
  serverTimestamp,
} from 'firebase/firestore';
import { db, OperationType, handleFirestoreError } from '@/lib/firebase';
import { formatMeasurements, hasNumericMeasurements, normalizeOrderStatus } from '@/lib/brand';
import { toAsciiDigits, validateIranPostalCode } from '@/lib/currency';
import { telegramService } from '@/services/telegram';
import { adminAuthService } from '@/services/adminAuth';
import {
  approveOrderRequestTx,
  rejectOrderRequestTx,
  approvePaymentTx,
  rejectPaymentTx,
  updateOrderStatusTx,
  formatTxError,
} from '@/services/orderTransactions';

const ORDERS_COL = 'orders';
const ITEMS_COL = 'orderItems';
const TRACKERS_COL = 'orderTrackers';

export const MAX_ORDER_DISTINCT_ITEMS = 5;
export const MAX_ITEM_QTY = 10;

const ALLOWED_FITS = new Set(['snug', 'normal', 'loose']);

function phoneLast10(phone) {
  const digits = toAsciiDigits(phone).replace(/\D/g, '');
  if (digits.length < 10) return '';
  return digits.slice(-10);
}

function toIsoOrNull(val) {
  if (!val) return null;
  if (typeof val?.toDate === 'function') return val.toDate().toISOString();
  const ms = Date.parse(String(val));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function generateClientRef() {
  const rand =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `ord_${Date.now().toString(36)}_${rand}`;
}

function normalizeClientRef(raw) {
  const clean = String(raw || '').replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 120);
  if (clean.length >= 12) return clean;
  return generateClientRef();
}

/**
 * Legacy helper retained only for compatibility; guest checkout now executes
 * unconditionally via server-authoritative POST /api/orders/guest.
 */
export async function ensureCustomerAuth() {
  try {
    const adminSession = await adminAuthService.fetchAdminSession();
    if (adminSession?.authenticated && adminSession.firebaseUid) {
      return { uid: adminSession.firebaseUid, isAdminBroker: true };
    }
  } catch {
    // ignore
  }
  return { uid: 'guest_server_order', isGuestServer: true };
}

function mapOrderDoc(snap, items = []) {
  const d = snap.data() || {};
  const createdAt = toIsoOrNull(d.createdAt);
  const updatedAt = toIsoOrNull(d.updatedAt);
  const reservationExpiresAt = toIsoOrNull(d.reservationExpiresAt);
  const paidAt = toIsoOrNull(d.paidAt);
  const approvedAt = toIsoOrNull(d.approvedAt);
  const rejectedAt = toIsoOrNull(d.rejectedAt);
  const handedToCarrierAt = toIsoOrNull(d.handedToCarrierAt);
  const canceledAt = toIsoOrNull(d.canceledAt);
  const stockReleasedAt = toIsoOrNull(d.stockReleasedAt);
  const telegramLinkedAt = toIsoOrNull(d.telegramLinkedAt);
  const receiptReceivedAt = toIsoOrNull(d.receiptReceivedAt);
  const paymentReviewedAt = toIsoOrNull(d.paymentReviewedAt);
  const shippingDeadlineAt = toIsoOrNull(d.shippingDeadlineAt);
  const slaWarning20hSentAt = toIsoOrNull(d.slaWarning20hSentAt);
  const slaOverdue24hSentAt = toIsoOrNull(d.slaOverdue24hSentAt);

  return {
    id: snap.id,
    orderId: snap.id,
    orderCode: d.orderCode || '',
    order_code: d.orderCode || '',
    clientRef: d.clientRef || snap.id,
    customerUid: d.customerUid || '',
    trackKey: d.trackKey || '',
    itemIds: Array.isArray(d.itemIds) ? d.itemIds : [],
    items,
    customerName: d.customerName || '',
    customer_name: d.customerName || '',
    phone: d.phone || '',
    address: d.address || '',
    postalCode: d.postalCode || '',
    postal_code: d.postalCode || '',
    status: d.status || 'awaiting_admin_confirmation',
    paymentStatus: d.paymentStatus || 'unpaid',
    payment_status: d.paymentStatus || 'unpaid',
    paymentProvider: d.paymentProvider || '',
    paymentRef: d.paymentRef || '',
    paidAt,
    approvedAt,
    approvedBy: d.approvedBy || '',
    rejectedAt,
    rejectReason: d.rejectReason || '',
    telegramChatId: d.telegramChatId || '',
    telegramUserId: d.telegramUserId || '',
    telegramUsername: d.telegramUsername || '',
    telegramLinkedAt,
    receiptPublicId: d.receiptPublicId || '',
    receiptFormat: d.receiptFormat || '',
    receiptBytes: Number(d.receiptBytes || 0),
    receiptReceivedAt,
    receiptTelegramFileId: d.receiptTelegramFileId || '',
    hasReceipt: Boolean(d.receiptPublicId || d.receiptTelegramFileId),
    paymentReviewedAt,
    paymentReviewedBy: d.paymentReviewedBy || '',
    paymentAdminNote: d.paymentAdminNote || '',
    paymentVerificationMethod: d.paymentVerificationMethod || '',
    paymentVerifiedByUid: d.paymentVerifiedByUid || '',
    paymentBankCreditVerified: d.paymentBankCreditVerified === true,
    paymentReceiptSha256: d.paymentReceiptSha256 || '',
    paymentTxRefHash: d.paymentTxRefHash || '',
    paymentRiskLevel: d.paymentRiskLevel || '',
    paymentFlagCount: Number(d.paymentFlagCount || 0),
    paymentProofId: d.paymentProofId || '',
    shippingDeadlineAt,
    slaWarning20hSentAt,
    slaOverdue24hSentAt,
    shippingMethod: d.shippingMethod || 'post',
    shipping_method: d.shippingMethod || 'post',
    shippingCost: Number(d.shippingCost || 0),
    shipping_cost: Number(d.shippingCost || 0),
    carrier: d.carrier || '',
    trackingCode: d.trackingCode || '',
    tracking_code: d.trackingCode || '',
    handedToCarrierAt,
    handed_to_carrier_at: handedToCarrierAt,
    subtotal: Number(d.subtotal || 0),
    discountCode: d.discountCode || '',
    discount_code: d.discountCode || '',
    discountAmount: Number(d.discountAmount || 0),
    discount_amount: Number(d.discountAmount || 0),
    total: Number(d.total || 0),
    itemsSummary: d.itemsSummary || '',
    items_summary: d.itemsSummary || '',
    measurements: d.measurements || '',
    notes: d.notes || '',
    stockReserved: Boolean(d.stockReserved),
    stockReleased: Boolean(d.stockReleased),
    stockReleasedAt,
    reservationMinutes: Number(d.reservationMinutes || 60),
    reservationExpiresAt,
    canceledAt,
    cancelReason: d.cancelReason || '',
    statusHistory: Array.isArray(d.statusHistory) ? d.statusHistory : [],
    createdAt,
    created_date: createdAt,
    updatedAt,
  };
}

/**
 * Server-authoritative Order Request Placement:
 * - Routes ALL guest & admin checkout requests through POST /api/orders/guest
 *   (completely eliminates client Firestore `Missing or insufficient permissions.`).
 * - Enforces mandatory size selection, authoritative server pricing, and 10-digit postal code.
 * - Creates order in status='awaiting_admin_confirmation' (no stock decrement or bank card release until admin approves).
 * - Immediately dispatches admin Telegram notification with Approve/Reject inline buttons + issues secure deep link.
 */
export async function placeOrder({
  clientRef,
  customer,
  items,
  discountCode = '',
  shippingMethod = 'post',
  measurements = '',
  notes = '',
}) {
  const customerName = String(customer?.name || '').trim().slice(0, 120);
  const phone = toAsciiDigits(String(customer?.phone || '')).trim().slice(0, 24);
  const address = String(customer?.address || '').trim().slice(0, 600);
  const postalCheck = validateIranPostalCode(customer?.postal_code ?? customer?.postalCode ?? '');

  if (!customerName || !phone || !address) {
    throw new Error('نام و نام خانوادگی، شماره تماس و آدرس کامل الزامی هستند.');
  }
  if (address.length < 5) {
    throw new Error('لطفاً آدرس کامل و دقیق پستی را وارد کنید.');
  }
  if (!phoneLast10(phone)) {
    throw new Error('شماره تماس باید حداقل ۱۰ رقم معتبر باشد.');
  }
  if (!postalCheck.ok) {
    throw new Error(postalCheck.error);
  }
  const postalCode = postalCheck.value;

  const rawItems = Array.isArray(items) ? items : [];
  if (rawItems.length === 0) {
    throw new Error('سبد خرید خالی است.');
  }
  if (rawItems.length > MAX_ORDER_DISTINCT_ITEMS) {
    throw new Error(
      `در هر سفارش حداکثر ${MAX_ORDER_DISTINCT_ITEMS} ردیف کالای متفاوت قابل ثبت است. لطفاً سبد خرید را در دو سفارش جداگانه ثبت کنید.`
    );
  }

  const ONE_SIZE_SET = new Set(['تک‌سایز', 'تک سایز', 'فری‌سایز', 'فری سایز', 'OS', 'ONE SIZE', 'ONESIZE']);
  const explicitOrderMeas = (
    typeof measurements === 'string' ? measurements : formatMeasurements(measurements)
  )
    .trim()
    .slice(0, 1000);

  const normalizedItems = [];
  for (const raw of rawItems) {
    const productId = String(raw?.productId || raw?.product_id || '').trim();
    if (!productId || !/^[a-zA-Z0-9_\-]{1,128}$/.test(productId)) {
      throw new Error('شناسه یکی از محصولات سبد خرید نامعتبر است.');
    }
    const qty = Math.floor(Number(raw?.qty ?? raw?.quantity ?? 1));
    if (!Number.isFinite(qty) || qty < 1 || qty > MAX_ITEM_QTY) {
      throw new Error(`تعداد هر ردیف کالا باید بین ۱ تا ${MAX_ITEM_QTY} عدد باشد.`);
    }
    const size = String(raw?.size || '').trim().slice(0, 32);
    if (!size) {
      throw new Error('انتخاب سایز برای تمام اقلام سفارش الزامی است.');
    }
    const color = String(raw?.color || '').trim().slice(0, 64);
    const variantId = String(raw?.variantId || raw?.variant_id || '').trim().slice(0, 128);
    const suggestedSize = String(raw?.suggestedSize || '').trim().slice(0, 32);
    const rawFit = String(raw?.fit || '').trim();
    const fit = ALLOWED_FITS.has(rawFit) ? rawFit : '';
    const itemMeasurements =
      typeof raw?.measurements === 'string'
        ? raw.measurements.trim().slice(0, 400)
        : formatMeasurements(raw?.measurements).slice(0, 400);
    const effectiveItemMeas = itemMeasurements || explicitOrderMeas.slice(0, 400);
    if (!ONE_SIZE_SET.has(size.toUpperCase()) && !hasNumericMeasurements(effectiveItemMeas)) {
      throw new Error('ثبت اندازه‌های عددی (مانند طول پا، دور کمر و ...) در بخش پیشنهاد سایز برای ثبت سفارش الزامی است.');
    }
    normalizedItems.push({
      productId,
      variantId,
      size,
      color,
      qty,
      suggestedSize,
      fit,
      measurements: effectiveItemMeas,
    });
  }

  const cleanClientRef = normalizeClientRef(clientRef);
  const cleanDiscountCode = toAsciiDigits(String(discountCode || '')).trim().toUpperCase();
  const cleanShipMethod = shippingMethod === 'tipax' ? 'tipax' : 'post';
  const cleanMeasurements =
    explicitOrderMeas ||
    normalizedItems
      .map((i) => i.measurements)
      .filter(Boolean)
      .join(' | ')
      .slice(0, 1000);

  const res = await fetch('/api/orders/guest', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: JSON.stringify({
      clientRef: cleanClientRef,
      customer: {
        name: customerName,
        phone,
        address,
        postalCode,
      },
      items: normalizedItems,
      discountCode: cleanDiscountCode,
      shippingMethod: cleanShipMethod,
      measurements: cleanMeasurements,
      notes: String(notes || '').trim().slice(0, 1000),
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || 'ثبت درخواست سفارش با خطا مواجه شد. لطفاً دوباره تلاش کنید.');
  }

  let telegramNotified = Boolean(data.telegramNotified ?? data.telegramAdminNotified);
  let telegramMessageId = data.telegramMessageId ?? null;
  let telegramMethod = data.telegramMethod ?? null;
  let telegramDeepLink = data.telegramDeepLink || data.deepLink || null;
  let telegramBotUsername = data.telegramBotUsername || data.botUsername || null;
  let telegramLinkError = data.telegramLinkError || null;
  const guestOrderToken = String(data.guestOrderToken || '');

  // Fallback non-blocking link/notify retry if server skipped either
  if (!telegramNotified || !telegramDeepLink) {
    const [tgNotifyRes, tgLinkRes] = await Promise.allSettled([
      !telegramNotified
        ? telegramService.notifyOrderCreated(data.orderId, { guestOrderToken })
        : Promise.resolve(null),
      !telegramDeepLink
        ? telegramService.createPaymentLink(data.orderId, { guestOrderToken })
        : Promise.resolve(null),
    ]);

    if (tgNotifyRes.status === 'fulfilled' && tgNotifyRes.value) {
      telegramNotified = Boolean(tgNotifyRes.value.ok);
      telegramMessageId = tgNotifyRes.value.message_id ?? telegramMessageId;
      telegramMethod = tgNotifyRes.value.method ?? telegramMethod;
    }

    if (tgLinkRes.status === 'fulfilled' && tgLinkRes.value?.ok && tgLinkRes.value.deepLink) {
      telegramDeepLink = tgLinkRes.value.deepLink;
      telegramBotUsername = tgLinkRes.value.botUsername || telegramBotUsername;
    } else if (tgLinkRes.status === 'fulfilled' && tgLinkRes.value?.error && !telegramLinkError) {
      telegramLinkError = tgLinkRes.value.error;
    }
  }

  return {
    ok: true,
    duplicate: Boolean(data.duplicate),
    orderId: data.orderId,
    order_id: data.orderId,
    orderCode: data.orderCode,
    order_code: data.orderCode,
    subtotal: Number(data.subtotal || 0),
    discountAmount: Number(data.discountAmount || 0),
    shippingCost: Number(data.shippingCost || 0),
    total: Number(data.total || 0),
    paymentStatus: data.paymentStatus || 'unpaid',
    status: data.status || 'awaiting_admin_confirmation',
    reservationMinutes: Number(data.reservationMinutes || 60),
    reservationExpiresAt: data.reservationExpiresAt || null,
    guestOrderToken,
    telegramNotified,
    telegramMessageId,
    telegramMethod,
    telegramDeepLink,
    telegramBotUsername,
    telegramLinkError,
  };
}

/**
 * Customer order tracking via rate-limited server route (zero PII exposed).
 */
export async function trackOrder(code, phone) {
  const cleanCode = toAsciiDigits(String(code || '')).trim().toUpperCase();
  const cleanPhone = toAsciiDigits(String(phone || '')).trim();
  const res = await fetch('/api/orders/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: cleanCode, phone: cleanPhone }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 429) {
    return {
      ok: false,
      found: false,
      rateLimited: true,
      retryAfterSec: data.retryAfterSec || 600,
      message: data.message || 'تعداد تلاش‌های پیگیری بیش از حد مجاز است. لطفاً دقایقی دیگر تلاش کنید.',
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      found: false,
      message: data.message || 'خطا در پیگیری سفارش.',
    };
  }
  return data;
}

/**
 * Admin-only: fetches all orders + their orderItems from Firestore.
 */
export async function getAllOrdersAdmin() {
  let ordersSnap;
  try {
    ordersSnap = await getDocs(query(collection(db, ORDERS_COL), limit(300)));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, ORDERS_COL);
  }

  let itemsSnap;
  try {
    itemsSnap = await getDocs(query(collection(db, ITEMS_COL), limit(600)));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, ITEMS_COL);
  }

  const itemsByOrder = new Map();
  for (const d of itemsSnap.docs) {
    const data = d.data() || {};
    const oid = data.orderId;
    if (!oid) continue;
    if (!itemsByOrder.has(oid)) itemsByOrder.set(oid, []);
    itemsByOrder.get(oid).push({
      id: d.id,
      ...data,
      createdAt: toIsoOrNull(data.createdAt),
    });
  }

  return ordersSnap.docs
    .map((snap) => mapOrderDoc(snap, itemsByOrder.get(snap.id) || []))
    .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
}

export async function approveOrderRequest(orderId, { note = '', actorLabel = 'مدیر فروشگاه (پنل)' } = {}) {
  const oid = String(orderId);
  let res;
  try {
    res = await approveOrderRequestTx(oid, { note, actorLabel });
  } catch (err) {
    const wrapped = /** @type {Error & { code?: string | null; firestoreOp?: string | null; firestorePath?: string | null; failingWriteName?: string | null; failingCondition?: string | null; firestoreSteps?: Array<{ op: string; path: string }> | null }} */ (
      new Error(formatTxError(err, 'تأیید موجودی و سفارش ناموفق بود.'))
    );
    wrapped.code = err?.code || null;
    wrapped.firestoreOp = err?.firestoreOp || null;
    wrapped.firestorePath = err?.firestorePath || null;
    wrapped.failingWriteName = err?.failingWriteName || null;
    wrapped.failingCondition = err?.failingCondition || null;
    wrapped.firestoreSteps = Array.isArray(err?.firestoreSteps) ? err.firestoreSteps : null;
    throw wrapped;
  }
  const notify = await telegramService.notifyOrderEventAfterTx(oid, 'approved').catch(() => ({}));
  const fresh = await getDoc(doc(db, ORDERS_COL, oid)).catch(() => null);
  return {
    ...res,
    state: notify?.state || (notify?.customerNotified ? 'sent' : notify?.customerLinked ? 'failed' : 'customer_not_linked'),
    duplicate: Boolean(notify?.duplicate),
    customerNotified: Boolean(notify?.customerNotified),
    customerLinked: Boolean(notify?.customerLinked),
    customerMessageId: notify?.customerMessageId ?? null,
    customerError: notify?.customerError ?? null,
    customerErrorMessageFa: notify?.customerErrorMessageFa ?? null,
    adminNotified: Boolean(notify?.adminNotified),
    order: fresh?.exists() ? mapOrderDoc(fresh) : null,
  };
}

export async function rejectOrderRequest(orderId, { reason = '', actorLabel = 'مدیر فروشگاه (پنل)' } = {}) {
  const oid = String(orderId);
  let res;
  try {
    res = await rejectOrderRequestTx(oid, { reason, actorLabel });
  } catch (err) {
    throw new Error(formatTxError(err, 'رد درخواست سفارش ناموفق بود.'));
  }
  const notify = await telegramService.notifyOrderEventAfterTx(oid, 'rejected', { reason }).catch(() => ({}));
  const fresh = await getDoc(doc(db, ORDERS_COL, oid)).catch(() => null);
  return {
    ...res,
    customerNotified: Boolean(notify?.customerNotified),
    adminNotified: Boolean(notify?.adminNotified),
    order: fresh?.exists() ? mapOrderDoc(fresh) : null,
  };
}

export async function updateOrderStatus(orderId, payload = {}) {
  const oid = String(orderId);
  let res;
  try {
    res = await updateOrderStatusTx(oid, payload);
  } catch (err) {
    throw new Error(formatTxError(err, 'تغییر وضعیت سفارش ناموفق بود.'));
  }
  const notify =
    res.status === 'handed_to_carrier'
      ? await telegramService.notifyOrderEventAfterTx(oid, 'shipped').catch(() => ({}))
      : {};
  const fresh = await getDoc(doc(db, ORDERS_COL, oid)).catch(() => null);
  return {
    ...res,
    customerNotified: Boolean(notify?.customerNotified),
    adminNotified: Boolean(notify?.adminNotified),
    order: fresh?.exists() ? mapOrderDoc(fresh) : null,
  };
}

/**
 * Admin-only: confirms real payment atomically via Firebase Client SDK runTransaction,
 * then sends post-commit Telegram notification.
 */
export async function confirmOrderPayment(
  orderId,
  {
    paymentRef = '',
    verificationMethod = '',
    bankCreditVerified = false,
    note = '',
    adminNote = '',
    actorLabel = 'مدیر فروشگاه (پنل)',
  } = {}
) {
  const oid = String(orderId);
  let res;
  try {
    res = await approvePaymentTx(oid, {
      paymentRef,
      verificationMethod,
      bankCreditVerified,
      note: note || adminNote,
      actorLabel,
    });
  } catch (err) {
    throw new Error(formatTxError(err, 'تأیید پرداخت سفارش ناموفق بود.'));
  }
  const notify = await telegramService.notifyOrderEventAfterTx(oid, 'payment_confirmed').catch(() => ({}));
  const fresh = await getDoc(doc(db, ORDERS_COL, oid)).catch(() => null);
  return {
    ...res,
    customerLinked: Boolean(notify?.customerLinked),
    customerNotified: Boolean(notify?.customerNotified),
    customerMessageId: notify?.customerMessageId ?? null,
    customerError: notify?.customerError ?? null,
    adminNotified: Boolean(notify?.adminNotified),
    telegramNotified: Boolean(notify?.customerNotified || notify?.adminNotified),
    telegramMessageId: notify?.customerMessageId ?? null,
    order: fresh?.exists() ? mapOrderDoc(fresh) : null,
  };
}

/**
 * Admin-only: rejects submitted payment receipt atomically via Firebase Client SDK runTransaction,
 * then sends post-commit Telegram notification.
 */
export async function rejectPaymentRequest(
  orderId,
  { reason = '', actorLabel = 'مدیر فروشگاه (پنل)' } = {}
) {
  const oid = String(orderId);
  let res;
  try {
    res = await rejectPaymentTx(oid, { reason, actorLabel });
  } catch (err) {
    throw new Error(formatTxError(err, 'رد رسید پرداخت ناموفق بود.'));
  }
  const notify = await telegramService.notifyOrderEventAfterTx(oid, 'payment_rejected', { reason }).catch(() => ({}));
  const fresh = await getDoc(doc(db, ORDERS_COL, oid)).catch(() => null);
  return {
    ...res,
    customerNotified: Boolean(notify?.customerNotified),
    adminNotified: Boolean(notify?.adminNotified),
    order: fresh?.exists() ? mapOrderDoc(fresh) : null,
  };
}

/**
 * Admin-only: updates order fulfillment/shipping status atomically via Firebase Client SDK runTransaction.
 */
export async function updateOrderFulfillment(orderId, patch) {
  const oid = String(orderId);
  if (patch?.status) {
    let res;
    try {
      res = await updateOrderStatusTx(oid, {
        status: patch.status,
        carrier: patch.carrier,
        trackingCode: patch.trackingCode,
        reason: patch.historyNote || patch.reason,
      });
    } catch (err) {
      throw new Error(
        formatTxError(
          err,
          patch.status === 'handed_to_carrier'
            ? 'ثبت تحویل به شرکت حمل ناموفق بود.'
            : 'تغییر وضعیت سفارش ناموفق بود.'
        )
      );
    }
    const notify =
      patch.status === 'handed_to_carrier'
        ? await telegramService.notifyOrderEventAfterTx(oid, 'shipped').catch(() => ({}))
        : {};
    const fresh = await getDoc(doc(db, ORDERS_COL, oid)).catch(() => null);
    return {
      ...res,
      customerNotified: Boolean(notify?.customerNotified),
      adminNotified: Boolean(notify?.adminNotified),
      telegramNotified: Boolean(notify?.customerNotified || notify?.adminNotified),
      telegramMessageId: notify?.customerMessageId ?? null,
      order: fresh?.exists() ? mapOrderDoc(fresh) : null,
    };
  }

  // Fallback for pure admin note edit on existing order
  const orderRef = doc(db, ORDERS_COL, oid);
  try {
    const snap = await getDoc(orderRef);
    if (!snap.exists()) throw new Error('سفارش یافت نشد.');
    const cur = snap.data();
    const updatePayload = {
      notes: String(patch?.notes ?? cur.notes ?? '').trim().slice(0, 1000),
      updatedAt: serverTimestamp(),
    };
    await updateDoc(orderRef, updatePayload);
    const fresh = await getDoc(orderRef);
    return { order: mapOrderDoc(fresh), telegramNotified: false, telegramMessageId: null };
  } catch (error) {
    if (error instanceof Error && error.message.includes('یافت نشد')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `${ORDERS_COL}/${oid}`);
  }
}

/**
 * Admin-only: cancels/expires an order and restores any reserved variant stock via Client SDK transaction.
 */
export async function cancelOrderAndReleaseStock(
  orderId,
  { reason = 'لغو توسط مدیر فروشگاه', expiredOnly = false } = {}
) {
  const oid = String(orderId);
  let res;
  try {
    res = await updateOrderStatusTx(oid, {
      status: expiredOnly ? 'expired' : 'cancelled',
      reason,
    });
  } catch (err) {
    throw new Error(formatTxError(err, 'لغو سفارش ناموفق بود.'));
  }
  return {
    skipped: false,
    released: Boolean(res?.released),
  };
}

/**
 * Admin-only: scans unpaid awaiting_payment orders whose reservation window has expired
 * and releases their stock idempotently via server workflow.
 */
export async function releaseExpiredReservations() {
  const orders = await getAllOrdersAdmin();
  const now = Date.now();
  const expiredUnpaid = orders.filter((o) => {
    const st = normalizeOrderStatus(o.status);
    if (o.paymentStatus === 'paid') return false;
    if (['cancelled', 'rejected', 'expired'].includes(st)) return false;
    if (o.stockReleased) return false;
    if (!o.stockReserved) return false;
    const expMs = Date.parse(o.reservationExpiresAt || '');
    return Number.isFinite(expMs) && expMs <= now;
  });

  let releasedOrders = 0;
  for (const ord of expiredUnpaid) {
    try {
      const res = await cancelOrderAndReleaseStock(ord.id, {
        reason: 'پایان مهلت رزرو سفارش و بازگشت خودکار موجودی',
        expiredOnly: true,
      });
      if (!res?.skipped) releasedOrders += 1;
    } catch {
      // continue scanning other orders
    }
  }
  return { checked: expiredUnpaid.length, releasedOrders };
}

export const ordersService = {
  MAX_ORDER_DISTINCT_ITEMS,
  MAX_ITEM_QTY,
  generateClientRef,
  ensureCustomerAuth,
  placeOrder,
  trackOrder,
  getAllOrdersAdmin,
  approveOrderRequest,
  rejectOrderRequest,
  updateOrderStatus,
  confirmOrderPayment,
  rejectPaymentRequest,
  updateOrderFulfillment,
  cancelOrderAndReleaseStock,
  releaseExpiredReservations,
};
