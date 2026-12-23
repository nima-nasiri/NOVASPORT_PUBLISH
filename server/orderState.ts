export const ORDER_STATUSES = [
  'awaiting_admin_confirmation',
  'rejected',
  'awaiting_payment',
  'payment_under_review',
  'payment_rejected',
  'paid',
  'ready_for_shipping',
  'handed_to_carrier',
  'in_transit',
  'delivered',
  'cancelled',
  'expired',
  // Legacy compatibility statuses
  'new',
  'confirmed',
  'preparing',
  'processing',
  'shipped',
  'shipping',
  'canceled',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const SHIPPABLE_ORDER_STATUSES = new Set<string>([
  'handed_to_carrier',
  'shipped',
  'in_transit',
  'shipping',
  'delivered',
]);

export const PAID_REQUIRED_STATUSES = new Set<string>([
  'paid',
  'ready_for_shipping',
  'preparing',
  'processing',
  'handed_to_carrier',
  'shipped',
  'in_transit',
  'shipping',
  'delivered',
]);

export const TERMINAL_ORDER_STATUSES = new Set<string>([
  'rejected',
  'cancelled',
  'canceled',
  'expired',
  'delivered',
]);

export function normalizeOrderStatus(status?: string | null): string {
  const s = String(status || '').trim();
  if (!s) return 'awaiting_admin_confirmation';
  if (s === 'canceled') return 'cancelled';
  if (s === 'shipped') return 'handed_to_carrier';
  if (s === 'shipping') return 'in_transit';
  return s;
}

export function isCancelledOrRejectedStatus(status?: string | null): boolean {
  const s = normalizeOrderStatus(status);
  return s === 'rejected' || s === 'cancelled' || s === 'expired';
}

export const PENDING_VERIFICATION_PAYMENT_STATUSES = new Set<string>([
  'pending_verification',
  'receipt_received',
  'under_review',
]);

export function isPendingVerificationPaymentStatus(paymentStatus?: string | null): boolean {
  return PENDING_VERIFICATION_PAYMENT_STATUSES.has(String(paymentStatus || '').trim());
}

export function isOrderReservationExpired(
  order?: { status?: string | null; reservationExpiresAt?: string | null } | null,
  nowMs: number = Date.now()
): boolean {
  if (!order) return false;
  if (normalizeOrderStatus(order.status) === 'expired') return true;
  if (!order.reservationExpiresAt) return false;
  const expMs = Date.parse(String(order.reservationExpiresAt));
  return Number.isFinite(expMs) && expMs < nowMs;
}

export function isShippablePaymentStatus(paymentStatus?: string | null): boolean {
  return String(paymentStatus || '').trim() === 'paid';
}

export function requiresPaidPaymentForStatus(status?: string | null): boolean {
  const raw = String(status || '').trim();
  const norm = normalizeOrderStatus(raw);
  return PAID_REQUIRED_STATUSES.has(raw) || PAID_REQUIRED_STATUSES.has(norm);
}

/**
 * Bank card details MUST ONLY be exposed after admin inventory approval
 * (`awaiting_payment` or `payment_rejected`), never while `awaiting_admin_confirmation`
 * or after cancellation/rejection/payment completion.
 */
export function allowsBankCardDispatch(status?: string | null, paymentStatus?: string | null): boolean {
  const raw = String(status || '').trim();
  const norm = normalizeOrderStatus(raw);
  const pay = String(paymentStatus || '').trim();
  if (pay === 'paid') return false;
  if (isCancelledOrRejectedStatus(norm)) return false;
  if (
    norm === 'awaiting_admin_confirmation' ||
    norm === 'payment_under_review' ||
    norm === 'ready_for_shipping' ||
    norm === 'paid' ||
    norm === 'handed_to_carrier' ||
    norm === 'in_transit' ||
    norm === 'delivered'
  ) {
    return false;
  }
  if (norm === 'awaiting_payment' || norm === 'payment_rejected') return true;
  if (raw === 'confirmed' || (raw === 'new' && pay === 'rejected')) return true;
  return pay === 'rejected' && (norm === 'awaiting_payment' || norm === 'payment_rejected');
}

/**
 * Customer receipt images/documents are accepted ONLY in `awaiting_payment`
 * or `payment_rejected` (or unpaid legacy `confirmed`).
 */
export function allowsReceiptUpload(status?: string | null, paymentStatus?: string | null): boolean {
  return allowsBankCardDispatch(status, paymentStatus);
}

const ALLOWED_TRANSITIONS: Record<string, Set<string>> = {
  awaiting_admin_confirmation: new Set([
    'awaiting_payment',
    'rejected',
    'cancelled',
    'canceled',
    'expired',
  ]),
  new: new Set([
    'awaiting_payment',
    'rejected',
    'confirmed',
    'cancelled',
    'canceled',
    'expired',
  ]),
  awaiting_payment: new Set([
    'payment_under_review',
    'payment_rejected',
    'paid',
    'ready_for_shipping',
    'rejected',
    'cancelled',
    'canceled',
    'expired',
  ]),
  confirmed: new Set([
    'awaiting_payment',
    'payment_under_review',
    'payment_rejected',
    'paid',
    'ready_for_shipping',
    'preparing',
    'handed_to_carrier',
    'rejected',
    'cancelled',
    'canceled',
    'expired',
  ]),
  payment_under_review: new Set([
    'paid',
    'ready_for_shipping',
    'payment_rejected',
    'cancelled',
    'canceled',
    'expired',
  ]),
  payment_rejected: new Set([
    'payment_under_review',
    'paid',
    'ready_for_shipping',
    'cancelled',
    'canceled',
    'expired',
  ]),
  paid: new Set([
    'ready_for_shipping',
    'handed_to_carrier',
    'shipped',
    'in_transit',
    'shipping',
    'delivered',
    'cancelled',
    'canceled',
  ]),
  ready_for_shipping: new Set([
    'handed_to_carrier',
    'shipped',
    'in_transit',
    'shipping',
    'delivered',
    'cancelled',
    'canceled',
  ]),
  preparing: new Set([
    'ready_for_shipping',
    'handed_to_carrier',
    'shipped',
    'in_transit',
    'shipping',
    'delivered',
    'cancelled',
    'canceled',
  ]),
  processing: new Set([
    'ready_for_shipping',
    'handed_to_carrier',
    'shipped',
    'in_transit',
    'shipping',
    'delivered',
    'cancelled',
    'canceled',
  ]),
  handed_to_carrier: new Set([
    'in_transit',
    'shipping',
    'delivered',
    'cancelled',
    'canceled',
  ]),
  shipped: new Set([
    'in_transit',
    'shipping',
    'delivered',
    'cancelled',
    'canceled',
  ]),
  in_transit: new Set(['delivered', 'cancelled', 'canceled']),
  shipping: new Set(['delivered', 'cancelled', 'canceled']),
  delivered: new Set([]),
  rejected: new Set([]),
  cancelled: new Set([]),
  canceled: new Set([]),
  expired: new Set([]),
};

export function canTransitionOrderStatus(
  fromStatus: string | null | undefined,
  toStatus: string | null | undefined,
  opts?: { paymentStatus?: string | null; isPaymentApprovalAction?: boolean }
): { ok: boolean; reason?: string } {
  const fromRaw = String(fromStatus || '').trim() || 'awaiting_admin_confirmation';
  const toRaw = String(toStatus || '').trim();
  if (!toRaw || !(ORDER_STATUSES as readonly string[]).includes(toRaw)) {
    return { ok: false, reason: 'وضعیت مقصد نامعتبر است.' };
  }
  if (fromRaw === toRaw) {
    return { ok: true };
  }
  const allowed = ALLOWED_TRANSITIONS[fromRaw] || ALLOWED_TRANSITIONS[normalizeOrderStatus(fromRaw)];
  if (!allowed || !allowed.has(toRaw)) {
    return {
      ok: false,
      reason: `تغییر وضعیت از «${fromRaw}» به «${toRaw}» در چرخه سفارش مجاز نیست.`,
    };
  }
  if (
    requiresPaidPaymentForStatus(toRaw) &&
    !opts?.isPaymentApprovalAction &&
    !isShippablePaymentStatus(opts?.paymentStatus)
  ) {
    return {
      ok: false,
      reason: 'پیش از تأیید نهایی پرداخت، امکان انتقال به وضعیت ارسال یا آماده‌سازی وجود ندارد.',
    };
  }
  return { ok: true };
}

export interface StatusHistoryEntry {
  status: string;
  at: string;
  by: string;
  note?: string;
}

export function appendStatusHistory(
  existing: unknown,
  entry: StatusHistoryEntry
): StatusHistoryEntry[] {
  const arr = Array.isArray(existing)
    ? existing
        .filter((x) => x && typeof x === 'object' && typeof (x as any).status === 'string')
        .map((x) => ({
          status: String((x as any).status),
          at: String((x as any).at || ''),
          by: String((x as any).by || 'system'),
          ...(typeof (x as any).note === 'string' && (x as any).note.trim()
            ? { note: String((x as any).note).trim().slice(0, 300) }
            : {}),
        }))
    : [];
  arr.push({
    status: String(entry.status),
    at: String(entry.at),
    by: String(entry.by || 'system'),
    ...(entry.note && entry.note.trim() ? { note: entry.note.trim().slice(0, 300) } : {}),
  });
  return arr.slice(-30);
}
