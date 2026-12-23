import crypto from 'node:crypto';
import {
  buildCustomerPaymentDetailsMessage,
  tgSendText,
} from './telegram.ts';
import {
  allowsBankCardDispatch,
  isCancelledOrRejectedStatus,
  normalizeOrderStatus,
} from './orderState.ts';

export type PaymentNotificationState =
  | 'pending'
  | 'sent'
  | 'failed'
  | 'customer_not_linked';

export interface TelegramSendResult {
  ok: boolean;
  messageId?: number;
  error?: string;
}

export interface TelegramCustomerFlowDeps {
  firestoreRestGet: (
    docPath: string,
    bearerToken?: string
  ) => Promise<{ status: number; data: Record<string, unknown> | null; errorMessage?: string }>;
  createTelegramLogIdempotent: (
    eventId: string,
    type: string,
    bearerToken: string,
    orderId?: string,
    status?: string
  ) => Promise<'created' | 'duplicate' | 'error'>;
  getBankPaymentSettings: (bearerToken: string) => Promise<{
    complete: boolean;
    cardNumber: string;
    cardHolder: string;
    bankName: string;
  }>;
  getTelegramToken: () => string;
  getPublicStorePhone: () => Promise<string>;
  sendText?: (token: string, chatId: string | number, text: string) => Promise<TelegramSendResult>;
  nowMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface PaymentRequestDeliveryResult {
  state: PaymentNotificationState;
  customerLinked: boolean;
  customerNotified: boolean;
  duplicate: boolean;
  messageId: number | null;
  error: string | null;
  errorMessageFa: string | null;
  resent: boolean;
}

export interface OrderPaymentNotificationStatus {
  state: PaymentNotificationState;
  customerLinked: boolean;
  messageId: number | null;
  lastError: string | null;
  lastAttemptAt: string | null;
  sentAt: string | null;
  attemptCount: number;
  canResend: boolean;
}

export interface TelegramLinkValidationResult {
  ok: boolean;
  action:
    | 'link'
    | 'already_linked_same_user'
    | 'reject';
  code?:
    | 'non_private_chat'
    | 'invalid_token_format'
    | 'token_not_found'
    | 'token_expired'
    | 'token_already_used'
    | 'order_not_found'
    | 'order_closed'
    | 'order_bound_to_other_user'
    | 'order_already_paid';
  messageFa?: string;
}

const DEFAULT_SLEEP = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const TELEGRAM_BOT_TOKEN_RE = /\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g;
const START_TOKEN_RE = /^[a-zA-Z0-9_\-]{20,64}$/;

export function hashTelegramLinkToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

/**
 * Normalizes Telegram API or internal errors into short safe diagnostic codes
 * (never leaks bot tokens, URLs, card numbers, or customer PII).
 */
export function sanitizeTelegramErrorCode(rawError: unknown): string {
  const cleaned = String(rawError ?? 'unknown_error')
    .replace(TELEGRAM_BOT_TOKEN_RE, '[redacted]')
    .replace(/https?:\/\/\S+/gi, '[url]')
    .trim()
    .toLowerCase();

  if (!cleaned) return 'unknown_error';
  if (cleaned.includes('blocked by the user') || cleaned.includes('bot_blocked')) return 'bot_blocked';
  if (cleaned.includes('user is deactivated')) return 'user_deactivated';
  if (cleaned.includes('chat not found')) return 'chat_not_found';
  if (cleaned.includes('too many requests') || cleaned.includes('429')) return 'rate_limited';
  if (cleaned.includes('bank_settings_incomplete')) return 'bank_settings_incomplete';
  if (cleaned.includes('telegram_not_configured')) return 'telegram_not_configured';
  if (cleaned.includes('order_state_not_payable')) return 'order_state_not_payable';
  if (cleaned.includes('timeout') || cleaned.includes('abort')) return 'timeout';
  if (cleaned.includes('network') || cleaned.includes('fetch failed') || cleaned.includes('econn')) {
    return 'network_error';
  }
  const httpMatch = cleaned.match(/http[_\s]?(\d{3})/);
  if (httpMatch) return `http_${httpMatch[1]}`;

  return cleaned.replace(/[^a-z0-9_\-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 48) || 'telegram_error';
}

export function mapTelegramErrorToPersian(code: string | null): string | null {
  if (!code) return null;
  switch (code) {
    case 'bot_blocked':
      return 'مشتری ربات تلگرام را مسدود (Block) کرده است.';
    case 'user_deactivated':
      return 'حساب تلگرام مشتری غیرفعال است.';
    case 'chat_not_found':
      return 'گفت‌وگوی خصوصی مشتری در تلگرام یافت نشد؛ مشتری باید روی Start بزند.';
    case 'rate_limited':
      return 'محدودیت موقت ارسال تلگرام (429). لطفاً چند لحظه بعد دوباره تلاش کنید.';
    case 'bank_settings_incomplete':
      return 'اطلاعات کارت بانکی در پنل مدیریت ← تنظیمات فروشگاه کامل نشده است.';
    case 'telegram_not_configured':
      return 'توکن ربات تلگرام روی سرور تنظیم نشده است.';
    case 'timeout':
    case 'network_error':
      return 'خطای موقت ارتباط با سرور تلگرام. می‌توانید دوباره ارسال کنید.';
    case 'order_state_not_payable':
      return 'وضعیت فعلی سفارش مجاز به ارسال پیام درخواست پرداخت نیست.';
    default:
      if (/^http_5\d\d$/.test(code)) {
        return 'خطای موقت سرور تلگرام. لطفاً لحظاتی بعد دوباره ارسال کنید.';
      }
      return 'ارسال پیام در تلگرام ناموفق بود. لطفاً دوباره تلاش کنید.';
  }
}

export function isTransientTelegramError(rawError: unknown): boolean {
  const code = sanitizeTelegramErrorCode(rawError);
  if (code === 'network_error' || code === 'timeout' || code === 'rate_limited') return true;
  if (/^http_5\d\d$/.test(code)) return true;
  return false;
}

export async function sendTelegramWithRetry(
  sendFn: () => Promise<TelegramSendResult>,
  opts: { maxAttempts?: number; baseDelayMs?: number; sleep?: (ms: number) => Promise<void> } = {}
): Promise<TelegramSendResult & { attempts: number }> {
  const maxAttempts = Math.max(1, Math.min(4, opts.maxAttempts ?? 3));
  const baseDelayMs = Math.max(0, opts.baseDelayMs ?? 300);
  const sleep = opts.sleep ?? DEFAULT_SLEEP;

  let lastRes: TelegramSendResult = { ok: false, error: 'unknown_error' };
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      lastRes = await sendFn();
    } catch (err) {
      lastRes = { ok: false, error: err instanceof Error ? err.message : 'network_error' };
    }
    if (lastRes.ok) {
      return { ...lastRes, attempts: attempt };
    }
    if (!isTransientTelegramError(lastRes.error) || attempt === maxAttempts) {
      return { ...lastRes, attempts: attempt };
    }
    if (baseDelayMs > 0) {
      await sleep(baseDelayMs * attempt);
    }
  }
  return { ...lastRes, attempts: maxAttempts };
}

/**
 * Pure validator for /start <TOKEN> private-chat linking.
 * Enforces single-use token, expiration, private-chat-only, order ownership,
 * and closed/paid order guards before any Firestore write runs.
 */
export function validateTelegramLinkAttempt(params: {
  chatType: string;
  startPayload: string;
  telegramUserId: string;
  linkDoc: Record<string, unknown> | null;
  orderDoc: Record<string, unknown> | null;
  nowMs?: number;
}): TelegramLinkValidationResult {
  const now = params.nowMs ?? Date.now();
  if (params.chatType && params.chatType !== 'private') {
    return {
      ok: false,
      action: 'reject',
      code: 'non_private_chat',
      messageFa: 'اتصال سفارش فقط در گفت‌وگوی خصوصی با ربات تلگرام مجاز است.',
    };
  }
  if (!START_TOKEN_RE.test(params.startPayload)) {
    return {
      ok: false,
      action: 'reject',
      code: 'invalid_token_format',
      messageFa: 'لینک اتصال معتبر نیست. لطفاً از دکمه اتصال داخل صفحه سفارش وب‌سایت استفاده کنید.',
    };
  }
  if (!params.linkDoc) {
    return {
      ok: false,
      action: 'reject',
      code: 'token_not_found',
      messageFa: 'این لینک اتصال معتبر نیست یا حذف شده است.',
    };
  }
  const expiresAtMs = params.linkDoc.expiresAt ? Date.parse(String(params.linkDoc.expiresAt)) : 0;
  if (!expiresAtMs || expiresAtMs < now) {
    return {
      ok: false,
      action: 'reject',
      code: 'token_expired',
      messageFa: 'مهلت اعتبار این لینک اتصال به پایان رسیده است.',
    };
  }
  if (!params.orderDoc) {
    return {
      ok: false,
      action: 'reject',
      code: 'order_not_found',
      messageFa: 'اطلاعات سفارش مرتبط یافت نشد.',
    };
  }

  const orderStatus = String(params.orderDoc.status || 'awaiting_admin_confirmation');
  const paymentStatus = String(params.orderDoc.paymentStatus || 'unpaid');
  if (isCancelledOrRejectedStatus(orderStatus)) {
    return {
      ok: false,
      action: 'reject',
      code: 'order_closed',
      messageFa: 'این سفارش رد، لغو یا منقضی شده است و امکان اتصال برای پرداخت ندارد.',
    };
  }
  if (paymentStatus === 'paid') {
    return {
      ok: false,
      action: 'reject',
      code: 'order_already_paid',
      messageFa: 'پرداخت این سفارش قبلاً تأیید شده است.',
    };
  }

  const boundUserId = params.orderDoc.telegramUserId ? String(params.orderDoc.telegramUserId) : '';
  const linkUsedBy = params.linkDoc.telegramUserId ? String(params.linkDoc.telegramUserId) : '';
  const tokenUsed = params.linkDoc.used === true;

  if ((boundUserId && boundUserId !== params.telegramUserId) || (linkUsedBy && linkUsedBy !== params.telegramUserId)) {
    return {
      ok: false,
      action: 'reject',
      code: 'order_bound_to_other_user',
      messageFa: 'این سفارش قبلاً به یک حساب تلگرام دیگر متصل شده است.',
    };
  }

  if (tokenUsed) {
    if (boundUserId && boundUserId === params.telegramUserId) {
      return {
        ok: true,
        action: 'already_linked_same_user',
        code: 'token_already_used',
      };
    }
    return {
      ok: false,
      action: 'reject',
      code: 'token_already_used',
      messageFa: 'این لینک یک‌بارمصرف قبلاً استفاده شده است.',
    };
  }

  return { ok: true, action: 'link' };
}

function parseMessageId(statusStr: string): number | null {
  const m = String(statusStr || '').match(/^sent:(\d+)$/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function parseFailedCode(statusStr: string): string | null {
  const s = String(statusStr || '');
  if (s.startsWith('failed:')) return s.slice('failed:'.length) || 'telegram_error';
  if (s === 'failed') return 'telegram_error';
  return null;
}

/**
 * Computes delivery status from immutable telegramLogs documents for an order
 * without requiring any schema loosening in firestore.rules.
 */
export function summarizeOrderPaymentLogs(params: {
  orderId: string;
  customerLinked: boolean;
  orderStatus: string;
  paymentStatus: string;
  logs: Array<Record<string, unknown>>;
}): OrderPaymentNotificationStatus {
  const relevant = params.logs
    .filter((d) => {
      const id = String(d.eventId || d.id || '');
      const oid = String(d.orderId || '');
      if (oid !== params.orderId) return false;
      const t = String(d.type || '');
      return (
        id.startsWith(`cust-card-${params.orderId}`) ||
        id.startsWith(`cust-card-resend-${params.orderId}`) ||
        id.startsWith(`cust-card-fail-${params.orderId}`) ||
        id.startsWith(`cust-card-unlinked-${params.orderId}`) ||
        t === 'customer_bank_card_sent' ||
        t === 'customer_bank_card_failed' ||
        t === 'customer_bank_card_unlinked'
      );
    })
    .sort((a, b) => Date.parse(String(b.createdAt || '')) - Date.parse(String(a.createdAt || '')));

  const sentEntry = relevant.find(
    (d) =>
      String(d.type || '') === 'customer_bank_card_sent' ||
      String(d.status || '').startsWith('sent')
  );
  const failedEntry = relevant.find(
    (d) =>
      String(d.type || '') === 'customer_bank_card_failed' ||
      String(d.status || '').startsWith('failed')
  );
  const latest = relevant[0] || null;
  const attemptCount = relevant.filter((d) =>
    ['customer_bank_card_sent', 'customer_bank_card_failed'].includes(String(d.type || ''))
  ).length;

  const canResend =
    params.customerLinked &&
    params.paymentStatus !== 'paid' &&
    !isCancelledOrRejectedStatus(params.orderStatus) &&
    allowsBankCardDispatch(params.orderStatus, params.paymentStatus);

  let state: PaymentNotificationState = 'pending';
  let lastError: string | null = null;
  let messageId: number | null = null;
  let sentAt: string | null = null;

  if (sentEntry) {
    sentAt = sentEntry.createdAt ? String(sentEntry.createdAt) : null;
    messageId = parseMessageId(String(sentEntry.status || ''));
  }

  if (!params.customerLinked) {
    state = 'customer_not_linked';
  } else if (latest && String(latest.type || '') === 'customer_bank_card_failed') {
    state = 'failed';
    lastError = parseFailedCode(String(latest.status || ''));
  } else if (sentEntry) {
    state = 'sent';
  } else if (failedEntry) {
    state = 'failed';
    lastError = parseFailedCode(String(failedEntry.status || ''));
  } else {
    state = 'pending';
  }

  return {
    state,
    customerLinked: params.customerLinked,
    messageId,
    lastError,
    lastAttemptAt: latest?.createdAt ? String(latest.createdAt) : null,
    sentAt,
    attemptCount,
    canResend,
  };
}

/**
 * Unified, idempotent payment-request Telegram notification sender.
 * Used by admin order approval (client-tx & server paths), /start <TOKEN> late linking,
 * and authorized admin resend action.
 * Never reports 'sent' unless Telegram API confirms ok: true.
 */
export async function deliverCustomerPaymentRequest(
  deps: TelegramCustomerFlowDeps,
  params: {
    orderId: string;
    order: Record<string, unknown>;
    bearerToken: string;
    forceResend?: boolean;
  }
): Promise<PaymentRequestDeliveryResult> {
  const sendText = deps.sendText ?? tgSendText;
  const nowMs = deps.nowMs ?? Date.now;
  const orderId = String(params.orderId);
  const order = params.order;
  const orderCode = String(order.orderCode || orderId);
  const orderStatus = normalizeOrderStatus(String(order.status || ''));
  const paymentStatus = String(order.paymentStatus || 'unpaid');
  const customerChatId = String(order.telegramChatId || '').trim();
  const forceResend = Boolean(params.forceResend);

  if (!allowsBankCardDispatch(orderStatus, paymentStatus)) {
    return {
      state: 'failed',
      customerLinked: Boolean(customerChatId),
      customerNotified: false,
      duplicate: false,
      messageId: null,
      error: 'order_state_not_payable',
      errorMessageFa: mapTelegramErrorToPersian('order_state_not_payable'),
      resent: false,
    };
  }

  if (!customerChatId) {
    await deps
      .createTelegramLogIdempotent(
        `cust-card-unlinked-${orderId}`,
        'customer_bank_card_unlinked',
        params.bearerToken,
        orderId,
        'customer_not_linked'
      )
      .catch(() => {});
    return {
      state: 'customer_not_linked',
      customerLinked: false,
      customerNotified: false,
      duplicate: false,
      messageId: null,
      error: null,
      errorMessageFa: null,
      resent: false,
    };
  }

  const sentinelId = `cust-card-${orderId}`;
  const existingSentinel = await deps.firestoreRestGet(
    `telegramLogs/${encodeURIComponent(sentinelId)}`,
    params.bearerToken
  );
  if (existingSentinel.status === 200 && existingSentinel.data && !forceResend) {
    return {
      state: 'sent',
      customerLinked: true,
      customerNotified: true,
      duplicate: true,
      messageId: parseMessageId(String(existingSentinel.data.status || '')),
      error: null,
      errorMessageFa: null,
      resent: false,
    };
  }

  const tgToken = deps.getTelegramToken();
  if (!tgToken) {
    await deps
      .createTelegramLogIdempotent(
        `cust-card-fail-${orderId}-${nowMs()}`,
        'customer_bank_card_failed',
        params.bearerToken,
        orderId,
        'failed:telegram_not_configured'
      )
      .catch(() => {});
    return {
      state: 'failed',
      customerLinked: true,
      customerNotified: false,
      duplicate: false,
      messageId: null,
      error: 'telegram_not_configured',
      errorMessageFa: mapTelegramErrorToPersian('telegram_not_configured'),
      resent: false,
    };
  }

  const bankSettings = await deps.getBankPaymentSettings(params.bearerToken);
  if (!bankSettings.complete || !bankSettings.cardNumber) {
    await deps
      .createTelegramLogIdempotent(
        `cust-card-fail-${orderId}-${nowMs()}`,
        'customer_bank_card_failed',
        params.bearerToken,
        orderId,
        'failed:bank_settings_incomplete'
      )
      .catch(() => {});
    return {
      state: 'failed',
      customerLinked: true,
      customerNotified: false,
      duplicate: false,
      messageId: null,
      error: 'bank_settings_incomplete',
      errorMessageFa: mapTelegramErrorToPersian('bank_settings_incomplete'),
      resent: false,
    };
  }

  const storePhone = await deps.getPublicStorePhone();
  const msgText = buildCustomerPaymentDetailsMessage({
    orderCode,
    total: Number(order.total || 0),
    cardHolder: bankSettings.cardHolder,
    bankName: bankSettings.bankName,
    cardNumber: bankSettings.cardNumber,
    storePhone,
  });

  const sent = await sendTelegramWithRetry(
    () => sendText(tgToken, customerChatId, msgText),
    { maxAttempts: 3, baseDelayMs: 250, sleep: deps.sleep }
  );

  if (!sent.ok) {
    const safeCode = sanitizeTelegramErrorCode(sent.error);
    await deps
      .createTelegramLogIdempotent(
        `cust-card-fail-${orderId}-${nowMs()}`,
        'customer_bank_card_failed',
        params.bearerToken,
        orderId,
        `failed:${safeCode}`.slice(0, 64)
      )
      .catch(() => {});
    return {
      state: 'failed',
      customerLinked: true,
      customerNotified: false,
      duplicate: false,
      messageId: null,
      error: safeCode,
      errorMessageFa: mapTelegramErrorToPersian(safeCode),
      resent: forceResend,
    };
  }

  const logId = existingSentinel.status === 200
    ? `cust-card-resend-${orderId}-${nowMs()}`
    : sentinelId;
  await deps
    .createTelegramLogIdempotent(
      logId,
      'customer_bank_card_sent',
      params.bearerToken,
      orderId,
      sent.messageId ? `sent:${sent.messageId}` : 'sent'
    )
    .catch(() => {});

  return {
    state: 'sent',
    customerLinked: true,
    customerNotified: true,
    duplicate: false,
    messageId: sent.messageId ?? null,
    error: null,
    errorMessageFa: null,
    resent: forceResend && existingSentinel.status === 200,
  };
}
