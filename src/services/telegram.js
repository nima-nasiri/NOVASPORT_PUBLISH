import { auth } from '@/lib/firebase';
import { getAdminCsrfHeaders, notifyAdminSessionExpired } from '@/services/adminAuth';

async function adminTelegramFetch(url, options = {}) {
  /** @type {Record<string, string>} */
  const headers = getAdminCsrfHeaders(options.headers || {});
  try {
    const user = auth.currentUser;
    if (user && !user.isAnonymous && !headers.Authorization) {
      const idToken = await user.getIdToken();
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }
    }
  } catch {
    // Proceed with server session cookie; server verifies auth strictly
  }
  const res = await fetch(url, {
    ...options,
    credentials: 'include',
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    const msg = data.message || 'نشست مدیریت منقضی شده است. لطفاً دوباره وارد شوید.';
    notifyAdminSessionExpired(msg);
    return { ok: false, unauthorized: true, error: 'admin_unauthorized', message: msg };
  }
  return { ...data, _httpOk: res.ok, _status: res.status };
}

export async function getTelegramStatus() {
  const data = await adminTelegramFetch('/api/telegram/status', { method: 'GET' });
  if (!data._httpOk) {
    throw new Error(data.message || 'خطا در بررسی وضعیت ربات تلگرام.');
  }
  return {
    configured: Boolean(data.configured),
    hasToken: Boolean(data.hasToken),
    hasChatId: Boolean(data.hasChatId),
  };
}

export async function getTelegramHealth() {
  const data = await adminTelegramFetch('/api/telegram/health', { method: 'GET' });
  if (!data._httpOk && !data.configured) {
    return { ok: false, error: data.message || data.error || 'بررسی سلامت ربات تلگرام ناموفق بود.' };
  }
  return data;
}

export async function sendTelegramTest() {
  const data = await adminTelegramFetch('/api/telegram/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  if (!data._httpOk && !data.error) {
    return { ok: false, error: data.message || 'ارسال پیام تست ناموفق بود.' };
  }
  return data;
}

export async function sendTelegramTestOrder() {
  const data = await adminTelegramFetch('/api/telegram/test-order', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  if (!data._httpOk && !data.error) {
    return { ok: false, error: data.message || 'ارسال تست سفارش ناموفق بود.' };
  }
  return data;
}

export async function getWebhookInfo() {
  return adminTelegramFetch('/api/telegram/webhook-info', { method: 'GET' });
}

export async function registerWebhook({ force = false, webhookUrl = '' } = {}) {
  return adminTelegramFetch('/api/telegram/webhook-register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force, ...(webhookUrl ? { webhookUrl } : {}) }),
  });
}

export async function enablePolling({ force = false } = {}) {
  return adminTelegramFetch('/api/telegram/polling-enable', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force }),
  });
}

export async function runFirestoreDiagnostic() {
  return adminTelegramFetch('/api/admin/firestore-diagnostic', { method: 'GET' });
}

export async function runFirestoreWriteTest() {
  return adminTelegramFetch('/api/admin/firestore-diagnostic/write-test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function getPaymentSettings() {
  return adminTelegramFetch('/api/admin/payment-settings', { method: 'GET' });
}

export async function savePaymentSettings({ cardNumber, cardHolder, bankName }) {
  return adminTelegramFetch('/api/admin/payment-settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cardNumber, cardHolder, bankName }),
  });
}

export async function approvePayment(
  orderId,
  {
    paymentRef = '',
    verificationMethod = '',
    bankCreditVerified = false,
    adminNote = '',
    note = '',
  } = {}
) {
  return adminTelegramFetch(`/api/admin/payments/${encodeURIComponent(orderId)}/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      paymentRef,
      verificationMethod,
      bankCreditVerified: bankCreditVerified === true,
      adminNote: adminNote || note,
    }),
  });
}

export async function fetchPaymentProof(orderId) {
  return adminTelegramFetch(`/api/admin/payments/${encodeURIComponent(orderId)}/proof`, {
    method: 'GET',
    cache: 'no-store',
  });
}

export async function rejectPayment(orderId, { reason }) {
  return adminTelegramFetch(`/api/admin/payments/${encodeURIComponent(orderId)}/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
}

export async function approveOrderRequest(orderId, { note = '' } = {}) {
  return adminTelegramFetch(`/api/admin/orders/${encodeURIComponent(orderId)}/approve-request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note }),
  });
}

export async function diagnoseOrderApprove(orderId, traceId = '') {
  const cleanTrace = String(traceId || '').trim();
  const qs = cleanTrace && /^[a-zA-Z0-9_]{3,32}$/.test(cleanTrace) ? `?traceId=${encodeURIComponent(cleanTrace)}` : '';
  return adminTelegramFetch(`/api/admin/orders/${encodeURIComponent(orderId)}/approve-diagnostic${qs}`, {
    method: 'GET',
    cache: 'no-store',
  });
}

export async function rejectOrderRequest(orderId, { reason }) {
  return adminTelegramFetch(`/api/admin/orders/${encodeURIComponent(orderId)}/reject-request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
}

export async function updateOrderStatus(orderId, payload) {
  return adminTelegramFetch(`/api/admin/orders/${encodeURIComponent(orderId)}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function shipOrder(orderId, { carrier, trackingCode }) {
  return adminTelegramFetch(`/api/admin/orders/${encodeURIComponent(orderId)}/ship`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ carrier, trackingCode }),
  });
}

export async function runSlaCheck() {
  return adminTelegramFetch('/api/admin/sla/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Fetches private receipt image bytes via the admin-authenticated server proxy
 * and returns a local object URL (never exposes a public permanent Cloudinary URL).
 */
export async function fetchReceiptImageBlobUrl(orderId) {
  const res = await fetch(`/api/admin/receipts/${encodeURIComponent(orderId)}/image`, {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    headers: getAdminCsrfHeaders(),
  });
  if (res.status === 401) {
    notifyAdminSessionExpired();
    throw new Error('نشست مدیریت منقضی شده است.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.message || data.error || `دریافت تصویر رسید ناموفق بود (کد ${res.status})`);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

/**
 * Generates a secure unguessable Telegram Deep Link for the newly placed order.
 * Uses the customer's anonymous Firebase ID token or active admin session.
 */
export async function createPaymentLink(orderId, { guestOrderToken = '' } = {}) {
  try {
    /** @type {Record<string, string>} */
    const headers = getAdminCsrfHeaders({ 'Content-Type': 'application/json' });
    if (guestOrderToken) {
      headers['X-Guest-Order-Token'] = guestOrderToken;
    }
    const user = auth.currentUser;
    if (user) {
      const idToken = await user.getIdToken();
      headers.Authorization = `Bearer ${idToken}`;
    }
    const res = await fetch('/api/telegram/payment-link', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ orderId }),
    });
    return await res.json().catch(() => ({ ok: false, error: 'invalid_response' }));
  } catch (err) {
    return { ok: false, error: err?.message || 'network_error' };
  }
}

/**
 * Notification 1: Size Request (Server verifies active product from Firestore)
 */
export async function notifySizeRequest({
  eventId,
  productId,
  measurements,
  fit,
  suggestedSize,
  chosenSize,
  reason,
  consent,
}) {
  try {
    const res = await fetch('/api/telegram/size-request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId,
        productId,
        measurements,
        fit,
        suggestedSize,
        chosenSize,
        reason,
        consent: consent === true,
      }),
    });
    return await res.json().catch(() => ({ ok: false, error: 'invalid_response' }));
  } catch (err) {
    return { ok: false, error: err?.message || 'network_error' };
  }
}

/**
 * Notification 2: New Order (Server verifies real Firestore order & items using guest token or admin cookie)
 */
export async function notifyOrderCreated(orderId, { guestOrderToken = '' } = {}) {
  try {
    /** @type {Record<string, string>} */
    const headers = getAdminCsrfHeaders({ 'Content-Type': 'application/json' });
    if (guestOrderToken) {
      headers['X-Guest-Order-Token'] = guestOrderToken;
    }
    const user = auth.currentUser;
    if (user) {
      const idToken = await user.getIdToken();
      headers.Authorization = `Bearer ${idToken}`;
    }
    const res = await fetch('/api/telegram/order-created', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ orderId }),
    });
    return await res.json().catch(() => ({ ok: false, error: 'invalid_response' }));
  } catch (err) {
    return { ok: false, error: err?.message || 'network_error' };
  }
}

/**
 * Notifications 3 & 4: Payment Confirmed or Order Shipped (Admin-only, verified from Firestore)
 */
export async function notifyOrderEvent(orderId, type) {
  try {
    const data = await adminTelegramFetch('/api/telegram/order-event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, type }),
    });
    return data;
  } catch (err) {
    return { ok: false, error: err?.message || 'network_error' };
  }
}

/**
 * Admin-only: manually resend full order summary notification to store manager Telegram chat
 * without creating duplicate orders.
 */
export async function resendOrderNotification(orderId) {
  try {
    return await adminTelegramFetch(`/api/admin/orders/${encodeURIComponent(orderId)}/resend-telegram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return { ok: false, error: err?.message || 'network_error' };
  }
}

/**
 * Admin-only: batched lookup of customer Telegram payment-request delivery states
 * (pending | sent | failed | customer_not_linked) without N+1 calls.
 */
export async function getOrdersTelegramStatus(orderIds) {
  const cleanIds = Array.isArray(orderIds)
    ? orderIds.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 100)
    : [];
  if (cleanIds.length === 0) return { ok: true, statuses: {} };
  try {
    return await adminTelegramFetch('/api/admin/orders/telegram-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderIds: cleanIds }),
    });
  } catch (err) {
    return { ok: false, statuses: {}, error: err?.message || 'network_error' };
  }
}

/**
 * Admin-only: authorized resend of customer payment-request & bank details to their
 * linked private Telegram chat (enforces duplicate guard unless forceResend is true).
 */
export async function resendPaymentRequest(orderId, { forceResend = false } = {}) {
  try {
    return await adminTelegramFetch(`/api/admin/orders/${encodeURIComponent(orderId)}/resend-payment-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceResend: Boolean(forceResend) }),
    });
  } catch (err) {
    return {
      ok: false,
      state: 'failed',
      customerNotified: false,
      error: err?.message || 'network_error',
    };
  }
}

/**
 * Inspects a one-time Telegram admin action token (read-only).
 */
export async function inspectTelegramAction(token) {
  const clean = String(token || '').trim();
  if (!clean) return { ok: false, error: 'invalid_token', message: 'توکن لینک نامعتبر است.' };
  return adminTelegramFetch(`/api/admin/telegram-action/${encodeURIComponent(clean)}`, {
    method: 'GET',
    cache: 'no-store',
  });
}

/**
 * Consumes a one-time Telegram admin action token ONLY after the Client SDK transaction commits.
 */
export async function consumeTelegramAction(token) {
  const clean = String(token || '').trim();
  if (!clean) return { ok: false, error: 'invalid_token' };
  return adminTelegramFetch(`/api/admin/telegram-action/${encodeURIComponent(clean)}/consume`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Best-effort post-commit notification: server verifies the committed Firestore state matches
 * before emitting any Telegram message (strictly read-only on order/stock documents).
 */
export async function notifyOrderEventAfterTx(orderId, event, { reason = '' } = {}) {
  try {
    return await adminTelegramFetch(`/api/admin/orders/${encodeURIComponent(orderId)}/notify-event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event, ...(reason ? { reason } : {}) }),
    });
  } catch (err) {
    return { ok: false, customerNotified: false, adminNotified: false, error: err?.message || 'network_error' };
  }
}

export const telegramService = {
  getTelegramStatus,
  getTelegramHealth,
  sendTelegramTest,
  sendTelegramTestOrder,
  getWebhookInfo,
  registerWebhook,
  enablePolling,
  runFirestoreDiagnostic,
  runFirestoreWriteTest,
  getPaymentSettings,
  savePaymentSettings,
  approvePayment,
  fetchPaymentProof,
  rejectPayment,
  approveOrderRequest,
  diagnoseOrderApprove,
  rejectOrderRequest,
  updateOrderStatus,
  shipOrder,
  runSlaCheck,
  fetchReceiptImageBlobUrl,
  createPaymentLink,
  notifySizeRequest,
  notifyOrderCreated,
  notifyOrderEvent,
  resendOrderNotification,
  getOrdersTelegramStatus,
  resendPaymentRequest,
  inspectTelegramAction,
  consumeTelegramAction,
  notifyOrderEventAfterTx,
};
