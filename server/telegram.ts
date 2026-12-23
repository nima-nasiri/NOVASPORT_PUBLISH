// ماژول مستقل تلگرام NOVA SPORT
// حفظ ربات موجود (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID)، پشتیبانی از ارسال چندعکس،
// دکمه‌های شیشه‌ای تأیید/رد موجودی مدیر، اتوماسیون پرداخت مشتری، دریافت رسید،
// تأیید/رد رسید، هشدارهای SLA ۲۰ و ۲۴ ساعته و رهگیری واقعی

const API = 'https://api.telegram.org';

export const esc = (s: unknown): string =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

export const MEAS_LABELS: Record<string, string> = {
  height: 'قد بدن',
  weight: 'وزن',
  waist: 'دور کمر',
  hip: 'دور باسن',
  thigh: 'دور ران',
  calf: 'دور ساق پا',
  pantLength: 'قد شلوار',
  inseam: 'قد داخل پا',
  leg: 'طول پا',
  chest: 'دور سینه',
  bust: 'دور سینه',
  underbust: 'دور زیر سینه',
  arm: 'دور بازو',
  shoulder: 'عرض شانه',
  sleeve: 'طول آستین',
  length: 'طول لباس',
};

export const FIT_LABELS: Record<string, string> = {
  snug: 'جذب',
  normal: 'معمولی',
  loose: 'آزاد',
};

export const STATUS_FA: Record<string, string> = {
  awaiting_admin_confirmation: 'در انتظار بررسی موجودی و تأیید مدیر',
  rejected: 'رد شده توسط مدیریت',
  awaiting_payment: 'تأیید موجودی — در انتظار واریز و ارسال رسید',
  payment_under_review: 'رسید دریافت شد (در انتظار بررسی مدیر)',
  payment_rejected: 'رسید رد شده — در انتظار ارسال رسید جدید',
  paid: 'پرداخت تأیید شده',
  ready_for_shipping: 'آماده ارسال',
  new: 'در انتظار بررسی',
  confirmed: 'تأییدشده',
  preparing: 'در حال آماده‌سازی',
  processing: 'در حال آماده‌سازی',
  handed_to_carrier: 'تحویل به شرکت حمل',
  shipped: 'ارسال‌شده',
  in_transit: 'در حال ارسال',
  shipping: 'در حال ارسال',
  delivered: 'تحویل‌شده',
  canceled: 'لغوشده',
  cancelled: 'لغوشده',
  expired: 'منقضی‌شده',
};

export const PAYMENT_FA: Record<string, string> = {
  unpaid: 'در انتظار پرداخت',
  pending_verification: 'در انتظار تأیید واریز بانکی (pending_verification)',
  receipt_received: 'رسید دریافت شده (در انتظار بررسی)',
  under_review: 'در حال بررسی رسید',
  paid: 'پرداخت‌شده',
  rejected: 'رسید رد شده',
  failed: 'پرداخت ناموفق',
  refunded: 'بازپرداخت‌شده',
};

export const SHIPPING_FA: Record<string, string> = {
  post: 'پست جمهوری اسلامی ایران',
  tipax: 'تیپاکس',
};

export const CARRIER_TRACKING_URLS: Record<string, string> = {
  post: 'https://tracking.post.ir/',
  tipax: 'https://tipaxco.com/tracking',
};

export function resolveCarrierTrackingUrl(carrier: string): string {
  const c = String(carrier || '').trim().toLowerCase();
  if (c === 'tipax' || c.includes('تیپاکس') || c.includes('tipax')) {
    return CARRIER_TRACKING_URLS.tipax;
  }
  return CARRIER_TRACKING_URLS.post;
}

export function fmtPrice(n: unknown): string {
  return n != null && n !== '' && Number.isFinite(Number(n))
    ? `${Number(n).toLocaleString('en-US')} تومان`
    : '—';
}

export function fmtCardNumberDisplay(cardNumber: string): string {
  const digits = String(cardNumber || '').replace(/\D/g, '');
  if (digits.length === 16) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8, 12)}-${digits.slice(12, 16)}`;
  }
  return String(cardNumber || '').trim();
}

export function fmtTehranDate(date?: Date | string | null): string {
  const d = date ? new Date(date) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' });
  return d.toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' });
}

export interface TelegramInlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export interface TelegramInlineKeyboardMarkup {
  inline_keyboard: TelegramInlineKeyboardButton[][];
}

export function buildAdminOrderRequestKeyboard(
  orderId: string,
  actionUrls?: { approveUrl?: string; rejectUrl?: string }
): TelegramInlineKeyboardMarkup {
  const row: TelegramInlineKeyboardButton[] = [];
  if (actionUrls?.approveUrl && /^https?:\/\//i.test(actionUrls.approveUrl)) {
    row.push({ text: '🔐 تأیید سفارش در پنل', url: actionUrls.approveUrl });
  } else {
    row.push({ text: '✅ تأیید موجودی و سفارش', callback_data: `ord_approve:${orderId}` });
  }
  if (actionUrls?.rejectUrl && /^https?:\/\//i.test(actionUrls.rejectUrl)) {
    row.push({ text: '❌ رد در پنل', url: actionUrls.rejectUrl });
  } else {
    row.push({ text: '❌ رد درخواست', callback_data: `ord_reject:${orderId}` });
  }
  return {
    inline_keyboard: [
      row,
      [{ text: '🔍 مشاهده جزئیات', callback_data: `ord_details:${orderId}` }],
    ],
  };
}

export function buildAdminReceiptReviewKeyboard(
  orderId: string,
  actionUrls?: { approveUrl?: string; rejectUrl?: string }
): TelegramInlineKeyboardMarkup | undefined {
  const cleanId = String(orderId || '').trim();
  if (!cleanId) return undefined;
  const detailsData = `ord_details:${cleanId}`;
  if (Buffer.byteLength(detailsData, 'utf8') > 64) {
    return undefined;
  }
  const row: TelegramInlineKeyboardButton[] = [];
  if (actionUrls?.approveUrl && /^https?:\/\//i.test(actionUrls.approveUrl)) {
    row.push({ text: '🔐 تأیید پرداخت در پنل', url: actionUrls.approveUrl });
  } else {
    const approveData = `pay_approve:${cleanId}`;
    if (Buffer.byteLength(approveData, 'utf8') <= 64) {
      row.push({ text: '✅ تأیید رسید و پرداخت', callback_data: approveData });
    }
  }
  if (actionUrls?.rejectUrl && /^https?:\/\//i.test(actionUrls.rejectUrl)) {
    row.push({ text: '❌ رد رسید در پنل', url: actionUrls.rejectUrl });
  } else {
    const rejectData = `pay_reject:${cleanId}`;
    if (Buffer.byteLength(rejectData, 'utf8') <= 64) {
      row.push({ text: '❌ رد رسید', callback_data: rejectData });
    }
  }
  return {
    inline_keyboard: [
      ...(row.length > 0 ? [row] : []),
      [{ text: '🔍 مشاهده جزئیات', callback_data: detailsData }],
    ],
  };
}

export interface TelegramOrderItem {
  name: string;
  code: string;
  variantSku?: string;
  size: string;
  color?: string;
  suggestedSize?: string;
  fit?: string;
  measurements?: string;
  liveStock?: number | null;
  qty: number;
  price: number;
  url?: string;
  imageUrl?: string;
}

export interface TelegramCaptionInput {
  type: 'order' | 'size_request' | 'payment_confirmed' | 'order_shipped' | 'test';
  product?: {
    id?: string;
    name?: string;
    code?: string;
    price?: number;
    url?: string;
    imageUrl?: string;
  };
  items?: TelegramOrderItem[];
  customer?: {
    name?: string;
    phone?: string;
    address?: string;
    postal_code?: string;
  };
  measurements?: Record<string, string | number>;
  measurementsText?: string;
  fit?: string;
  suggestedSize?: string | null;
  chosenSize?: string | null;
  reason?: string;
  requestId?: string;
  orderCode?: string;
  orderId?: string;
  total?: number;
  subtotal?: number;
  discountAmount?: number;
  discountCode?: string;
  shippingCost?: number;
  shippingFree?: boolean;
  shippingMethod?: string;
  paymentStatus?: string;
  orderStatus?: string;
  carrier?: string;
  trackingCode?: string;
  handedToCarrierAt?: string | null;
  paymentRef?: string;
  createdAt?: string | null;
}

export function buildCaption(p: TelegramCaptionInput): { caption: string; extra: string; imageUrls: string[] } {
  const {
    type,
    product = {},
    items = [],
    customer = {},
    measurements,
    measurementsText,
    fit,
    suggestedSize,
    chosenSize,
    reason,
    requestId,
    orderCode,
    orderId,
    total,
    subtotal,
    discountAmount,
    discountCode,
    shippingCost,
    shippingFree,
    shippingMethod,
    paymentStatus,
    orderStatus,
    carrier,
    trackingCode,
    handedToCarrierAt,
    paymentRef,
    createdAt,
  } = p;

  const time = fmtTehranDate(createdAt);
  const out: string[] = [];
  const imageUrls: string[] = [];

  if (type === 'order') {
    const isPendingConfirmation =
      !orderStatus || orderStatus === 'awaiting_admin_confirmation' || orderStatus === 'new';
    if (isPendingConfirmation) {
      out.push('⏳ <b>درخواست جدید سفارش — نیازمند بررسی موجودی و تأیید مدیر</b>');
    } else if (paymentStatus !== 'paid') {
      out.push('⏳ <b>در انتظار پرداخت</b>');
    }
    out.push('🟥 <b>سفارش NOVA SPORT</b>');
    if (orderCode) out.push(`🧾 شماره سفارش: <b>${esc(orderCode)}</b>`);
    out.push('');

    if (customer.name || customer.phone || customer.address) {
      out.push('👤 <b>اطلاعات مشتری</b>');
      if (customer.name) out.push(`نام: ${esc(customer.name)}`);
      if (customer.phone) out.push(`شماره تماس: <b>${esc(customer.phone)}</b>`);
      if (customer.address) out.push(`آدرس: ${esc(customer.address)}`);
      if (customer.postal_code) out.push(`کد پستی: <code>${esc(customer.postal_code)}</code>`);
      out.push('');
    }

    if (items.length) {
      out.push(`🛍 <b>اقلام سفارش (${items.length} قلم)</b>`);
      items.forEach((it, i) => {
        const qty = Number(it.qty) || 1;
        const unit = Number(it.price) || 0;
        const skuLabel = it.variantSku || it.code || '—';
        const meta = [`کد/SKU: ${esc(skuLabel)}`, `سایز انتخابی: <b>${esc(it.size || '—')}</b>`];
        if (it.color) meta.push(`رنگ: ${esc(it.color)}`);
        out.push(`${i + 1}) <b>${esc(it.name || '—')}</b>`);
        out.push(`   ${meta.join(' · ')}`);
        if (it.liveStock != null && Number.isFinite(Number(it.liveStock))) {
          out.push(`   موجودی ثبت‌شده سایز در سایت: <b>${Number(it.liveStock)} عدد</b>`);
        }
        if (it.suggestedSize || it.fit) {
          const fitParts: string[] = [];
          if (it.suggestedSize) fitParts.push(`سایز پیشنهادی: ${esc(it.suggestedSize)}`);
          if (it.fit) fitParts.push(`فیت: ${esc(FIT_LABELS[it.fit] || it.fit)}`);
          out.push(`   ${fitParts.join(' · ')}`);
        }
        if (it.measurements) {
          out.push(`   اندازه‌ها: ${esc(it.measurements)}`);
        }
        out.push(`   تعداد: ${qty} × ${fmtPrice(unit)} = <b>${fmtPrice(unit * qty)}</b>`);
        if (it.imageUrl && /^https?:\/\//i.test(it.imageUrl) && !imageUrls.includes(it.imageUrl)) {
          imageUrls.push(it.imageUrl);
        }
      });
      out.push('');
    }

    const cleanMeasText =
      String(measurementsText || '').trim() ||
      items
        .map((it) => {
          const m = String(it.measurements || '').trim();
          if (!m) return '';
          return items.length > 1 ? `${it.name} (${it.size || '—'}): ${m}` : m;
        })
        .filter(Boolean)
        .join(' | ')
        .trim();
    const hasMeasObj = measurements && Object.keys(measurements).length > 0;
    if (cleanMeasText || hasMeasObj) {
      out.push('📐 <b>اندازه‌های عددی مشتری (پیشنهاد سایز)</b>');
      if (cleanMeasText) {
        out.push(`<b>${esc(cleanMeasText)}</b>`);
      } else if (measurements) {
        for (const [k, v] of Object.entries(measurements)) {
          if (v !== '' && v != null) {
            const unit = k === 'weight' ? 'kg' : 'cm';
            out.push(`• ${esc(MEAS_LABELS[k] || k)}: <b>${esc(v)} ${unit}</b>`);
          }
        }
      }
      out.push('');
    }

    out.push('💰 <b>مبالغ</b>');
    if (subtotal != null) out.push(`جمع اقلام: ${fmtPrice(subtotal)}`);
    if (discountAmount && discountAmount > 0) {
      out.push(`تخفیف${discountCode ? ` (${esc(discountCode)})` : ''}: ${fmtPrice(discountAmount)} −`);
    }
    if (shippingMethod) {
      const label = `هزینه ارسال (${esc(SHIPPING_FA[shippingMethod] || shippingMethod)})`;
      if (Number(shippingCost) > 0) out.push(`${label}: ${fmtPrice(shippingCost)}`);
      else if (shippingFree) out.push(`${label}: رایگان`);
      else out.push(`${label}: پس از تأیید فروشگاه`);
    }
    if (total != null) {
      out.push(`<b>مبلغ کل: ${fmtPrice(total)}</b>`);
    }
    out.push('');

    if (shippingMethod) out.push(`🚚 روش ارسال: ${esc(SHIPPING_FA[shippingMethod] || shippingMethod)}`);
    out.push(`💳 وضعیت پرداخت: ${esc(PAYMENT_FA[paymentStatus || 'unpaid'] || paymentStatus || 'در انتظار پرداخت')}`);
    out.push(`📦 وضعیت سفارش: ${esc(STATUS_FA[orderStatus || 'awaiting_admin_confirmation'] || orderStatus || 'در انتظار بررسی موجودی')}`);
    if (isPendingConfirmation) {
      out.push('🔐 <i>شماره کارت تا پیش از تأیید موجودی توسط شما برای مشتری ارسال نمی‌شود.</i>');
    }
    out.push(`🕒 زمان ثبت: ${esc(time)}`);
    if (orderId) out.push(`🆔 شناسه: ${esc(orderId)}`);
  } else if (type === 'size_request') {
    out.push('🟦 <b>درخواست جدید پیشنهاد سایز — NOVA SPORT</b>');
    out.push('');
    if (product.name) out.push(`👕 محصول: <b>${esc(product.name)}</b>`);
    if (product.code) out.push(`🏷 SKU: <b>${esc(product.code)}</b>`);
    if (product.price != null) out.push(`💰 قیمت: ${fmtPrice(product.price)}`);
    if (product.url) out.push(`🔗 لینک محصول: ${esc(product.url)}`);
    if (product.imageUrl && /^https?:\/\//i.test(product.imageUrl)) {
      imageUrls.push(product.imageUrl);
    }
    out.push('');

    if (measurements && Object.keys(measurements).length) {
      out.push('📐 <b>اندازه‌های مشتری</b>');
      for (const [k, v] of Object.entries(measurements)) {
        if (v !== '' && v != null) {
          out.push(`• ${esc(MEAS_LABELS[k] || k)}: <b>${esc(v)} cm</b>`);
        }
      }
      out.push('');
    }
    if (fit) out.push(`🎚 میزان آزادی لباس: ${esc(FIT_LABELS[fit] || fit)}`);
    if (suggestedSize) out.push(`✅ سایز پیشنهادی: <b>${esc(suggestedSize)}</b>`);
    if (chosenSize) out.push(`🛒 سایز انتخابی: <b>${esc(chosenSize)}</b>`);
    if (reason) out.push(`📝 توضیح موتور: ${esc(reason)}`);
    out.push('');
    out.push(`🕒 زمان درخواست: ${esc(time)}`);
    if (requestId) out.push(`🆔 شناسه درخواست: ${esc(requestId)}`);
  } else if (type === 'payment_confirmed') {
    out.push('✅ <b>پرداخت سفارش تأیید شد — NOVA SPORT</b>');
    out.push('');
    if (orderCode) out.push(`🧾 شماره سفارش: <b>${esc(orderCode)}</b>`);
    if (total != null) out.push(`💰 مبلغ پرداختی: <b>${fmtPrice(total)}</b>`);
    if (paymentRef) out.push(`🔖 شماره پیگیری پرداخت: ${esc(paymentRef)}`);
    if (customer.name) out.push(`👤 مشتری: ${esc(customer.name)}`);
    out.push(`🕒 زمان تأیید: ${esc(time)}`);
    if (orderId) out.push(`🆔 شناسه سفارش: ${esc(orderId)}`);
  } else if (type === 'order_shipped') {
    out.push('🚚 <b>سفارش تحویل شرکت حمل شد</b>');
    out.push('');
    if (orderCode) out.push(`🧾 شماره سفارش: <b>${esc(orderCode)}</b>`);
    out.push(`🏢 شرکت حمل: <b>${esc(carrier || (shippingMethod ? SHIPPING_FA[shippingMethod] : '—'))}</b>`);
    out.push(`🔎 شماره رهگیری: <b>${esc(trackingCode || 'ثبت نشده')}</b>`);
    out.push(`📅 تاریخ تحویل به شرکت حمل: ${esc(fmtTehranDate(handedToCarrierAt))}`);
    if (customer.name) out.push(`👤 مشتری: ${esc(customer.name)}`);
  } else {
    out.push('⚙️ <b>پیام آزمایشی NOVA SPORT</b>');
    out.push('اتصال ربات تلگرام به سرور مستقل NOVA SPORT برقرار است.');
    out.push(`🕒 ${esc(time)}`);
  }

  const full = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const CAPTION_LIMIT = 950;

  if (full.length <= CAPTION_LIMIT) {
    return { caption: full, extra: '', imageUrls };
  }

  const fallbackMeasHeader =
    String(measurementsText || '').trim() ||
    items
      .map((it) => String(it.measurements || '').trim())
      .filter(Boolean)
      .join(' | ')
      .trim();

  const shortHeader =
    type === 'order'
      ? `${!orderStatus || orderStatus === 'awaiting_admin_confirmation' || orderStatus === 'new' ? '⏳ درخواست جدید سفارش (نیازمند تأیید موجودی)\n' : paymentStatus !== 'paid' ? '⏳ در انتظار پرداخت\n' : ''}🟥 سفارش NOVA SPORT${orderCode ? `\n🧾 ${esc(orderCode)}` : ''}${fallbackMeasHeader ? `\n📐 ${esc(fallbackMeasHeader.slice(0, 220))}` : ''}`
      : '🟦 درخواست جدید پیشنهاد سایز — NOVA SPORT';

  const extra =
    full.length > 3900
      ? full.slice(0, 3900).split('\n').slice(0, -1).join('\n')
      : full;

  return { caption: shortHeader, extra, imageUrls };
}

// -----------------------------------------------------------------------------
// Customer Order & Payment Lifecycle Message Builders (Strict Card Privacy Gate)
// -----------------------------------------------------------------------------
export function buildCustomerPendingApprovalMessage(params: {
  orderCode: string;
  itemsSummary?: string;
  storePhone?: string;
}): string {
  const lines = [
    'سلام 👋',
    `درخواست سفارش شما با شماره <b>${esc(params.orderCode)}</b> و سایز انتخابی ثبت شد و برای بررسی موجودی به مدیر فروشگاه ارسال گردید ✅`,
  ];
  if (params.itemsSummary) {
    lines.push('', `🛍 اقلام درخواستی: ${esc(params.itemsSummary)}`);
  }
  lines.push(
    '',
    '⏳ پس از بررسی انبار و تأیید موجودی سایز انتخابی توسط مدیریت، شماره کارت بانکی و راهنمای واریز به‌صورت خودکار در همین چت برای شما ارسال خواهد شد.',
    '⚠️ لطفاً تا پیش از دریافت تأیید موجودی و شماره کارت، هیچ مبلغی واریز نکنید.'
  );
  if (params.storePhone) {
    lines.push('', `☎️ پشتیبانی فروشگاه: ${esc(params.storePhone)}`);
  }
  return lines.join('\n');
}

export function buildCustomerRequestRejectedMessage(params: {
  orderCode: string;
  reason?: string;
  storePhone?: string;
}): string {
  const lines = [
    `با عرض پوزش ❌ درخواست سفارش <b>${esc(params.orderCode)}</b> توسط مدیریت فروشگاه تأیید نشد.`,
  ];
  if (params.reason) {
    lines.push('', `📝 دلیل: ${esc(params.reason)}`);
  }
  lines.push(
    '',
    'هیچ مبلغی از شما دریافت نشده و نیازی به واریز وجه نیست.',
    'می‌توانید سایز یا محصول دیگری را در فروشگاه بررسی و ثبت کنید.'
  );
  if (params.storePhone) {
    lines.push('', `☎️ پشتیبانی فروشگاه: ${esc(params.storePhone)}`);
  }
  return lines.join('\n');
}

export function buildCustomerPaymentDetailsMessage(params: {
  orderCode: string;
  total: number;
  cardHolder: string;
  bankName: string;
  cardNumber: string;
  storePhone?: string;
}): string {
  const lines = [
    'سلام 👋',
    'سفارش و موجودی سایز انتخابی شما توسط مدیریت NOVA SPORT تأیید شد ✅',
    '',
    `شماره سفارش: <b>${esc(params.orderCode)}</b>`,
    `مبلغ قابل پرداخت: <b>${fmtPrice(params.total)}</b>`,
    '',
    'اطلاعات کارت جهت واریز:',
    `به نام: <b>${esc(params.cardHolder)}</b>`,
    `بانک: <b>${esc(params.bankName)}</b>`,
    `شماره کارت: <code>${esc(fmtCardNumberDisplay(params.cardNumber))}</code>`,
    '',
    'لطفاً پس از انجام واریز، تصویر واضح رسید پرداخت را همینجا در همین چت ارسال کنید.',
    'رسید شما توسط مدیریت فروشگاه بررسی و تأیید خواهد شد.',
  ];
  if (params.storePhone) {
    lines.push('', `☎️ پشتیبانی فروشگاه: ${esc(params.storePhone)}`);
  }
  return lines.join('\n');
}

export function buildCustomerReceiptReceivedMessage(params: { orderCode: string }): string {
  return [
    'تصویر رسید شما دریافت شد و در وضعیت «در انتظار بررسی و تأیید واریز» ثبت گردید ⏳',
    '',
    `شماره سفارش: <b>${esc(params.orderCode)}</b>`,
    'وضعیت پرداخت: در انتظار بررسی دستی و تطبیق با حساب بانکی فروشگاه',
    '',
    '⚠️ توجه: دریافت تصویر رسید به معنای تأیید پرداخت نیست. به‌محض تأیید واقعی واریز در حساب بانکی توسط مدیریت، نتیجه از طریق همین ربات اطلاع داده می‌شود.',
  ].join('\n');
}

export function buildCustomerPaymentConfirmedMessage(params: {
  orderCode: string;
  paymentRef?: string;
}): string {
  const lines = [
    'پرداخت شما با موفقیت تأیید شد ✅',
    '',
    `شماره سفارش: <b>${esc(params.orderCode)}</b>`,
  ];
  if (params.paymentRef) {
    lines.push(`شماره پیگیری پرداخت: <code>${esc(params.paymentRef)}</code>`);
  }
  lines.push(
    'سفارش شما اکنون در صف آماده‌سازی و ارسال قرار گرفته است.',
    '',
    'سفارش‌های تأییدشده حداکثر ظرف ۲۴ ساعت تحویل پست یا تیپاکس می‌شوند.',
    'به‌محض تحویل به شرکت حمل، کد رهگیری برای شما ارسال خواهد شد.'
  );
  return lines.join('\n');
}

export function buildCustomerReceiptRejectedMessage(params: {
  orderCode: string;
  reason: string;
  storePhone?: string;
}): string {
  const lines = [
    'رسید ارسالی شما تأیید نشد ❌',
    '',
    `شماره سفارش: <b>${esc(params.orderCode)}</b>`,
    `دلیل بررسی: ${esc(params.reason)}`,
    '',
    'لطفاً تصویر واضح و معتبر رسید واریز را مجدداً در همین چت ارسال کنید.',
  ];
  if (params.storePhone) {
    lines.push(`☎️ پشتیبانی فروشگاه: ${esc(params.storePhone)}`);
  }
  return lines.join('\n');
}

export function buildCustomerShippedMessage(params: {
  orderCode: string;
  carrier: string;
  trackingCode: string;
  trackingUrl?: string;
}): string {
  const carrierLabel = SHIPPING_FA[params.carrier] || params.carrier;
  const url = params.trackingUrl || resolveCarrierTrackingUrl(params.carrier);
  return [
    `سفارش شما تحویل <b>${esc(carrierLabel)}</b> شد 📦`,
    '',
    `شماره سفارش: <b>${esc(params.orderCode)}</b>`,
    `کد رهگیری: <code>${esc(params.trackingCode)}</code>`,
    '',
    'می‌توانید از طریق سامانه شرکت حمل وضعیت مرسوله خود را پیگیری کنید:',
    esc(url),
  ].join('\n');
}

// -----------------------------------------------------------------------------
// Store Admin Operational Notification Builders
// -----------------------------------------------------------------------------
export function buildAdminOrderApprovedNote(params: {
  orderCode: string;
  actorLabel?: string;
  customerLinked: boolean;
  cardSentToCustomer: boolean;
}): string {
  const lines = [
    `✅ <b>درخواست سفارش ${esc(params.orderCode)} تأیید شد</b>`,
    `👤 اقدام‌کننده: ${esc(params.actorLabel || 'مدیر فروشگاه')}`,
    `📦 وضعیت جدید: در انتظار واریز مشتری (موجودی رزرو شد)`,
    params.cardSentToCustomer
      ? '💳 شماره کارت به‌صورت خودکار برای مشتری در تلگرام ارسال شد.'
      : params.customerLinked
        ? '⚠️ مشتری به ربات متصل است اما ارسال خودکار شماره کارت با خطا مواجه شد.'
        : '🔗 مشتری هنوز ربات را استارت نزده است؛ به‌محض ورود با لینک سفارش، شماره کارت برایش ارسال می‌شود.',
    `🕒 زمان: ${esc(fmtTehranDate())}`,
  ];
  return lines.join('\n');
}

export function buildAdminOrderRejectedNote(params: {
  orderCode: string;
  actorLabel?: string;
  reason: string;
  customerNotified: boolean;
}): string {
  return [
    `❌ <b>درخواست سفارش ${esc(params.orderCode)} رد شد</b>`,
    `👤 اقدام‌کننده: ${esc(params.actorLabel || 'مدیر فروشگاه')}`,
    `📝 دلیل: ${esc(params.reason)}`,
    params.customerNotified
      ? '📩 اطلاع‌رسانی رد درخواست در تلگرام برای مشتری ارسال شد.'
      : 'ℹ️ مشتری هنوز به ربات تلگرام متصل نشده بود.',
    `🕒 زمان: ${esc(fmtTehranDate())}`,
  ].join('\n');
}

export function buildAdminCustomerLinkedMessage(params: {
  orderCode: string;
  customerName?: string;
  phone?: string;
  total?: number;
  telegramUsername?: string;
  telegramUserId: string;
  orderStatus?: string;
}): string {
  const statusLabel = params.orderStatus ? (STATUS_FA[params.orderStatus] || params.orderStatus) : '';
  const lines = [
    '🔗 <b>مشتری به ربات پرداخت متصل شد</b>',
    '',
    `🧾 شماره سفارش: <b>${esc(params.orderCode)}</b>`,
  ];
  if (params.customerName) lines.push(`👤 مشتری: ${esc(params.customerName)}`);
  if (params.phone) lines.push(`📞 تماس: ${esc(params.phone)}`);
  if (params.total != null) lines.push(`💰 مبلغ سفارش: <b>${fmtPrice(params.total)}</b>`);
  if (statusLabel) lines.push(`📦 وضعیت سفارش: ${esc(statusLabel)}`);
  lines.push(
    `💬 تلگرام مشتری: ${params.telegramUsername ? `@${esc(params.telegramUsername)}` : `شناسه ${esc(params.telegramUserId)}`}`,
    `🕒 زمان اتصال: ${esc(fmtTehranDate())}`
  );
  return lines.join('\n');
}

export function buildAdminReceiptReceivedCaption(params: {
  orderCode: string;
  customerName?: string;
  phone?: string;
  total?: number;
  telegramUsername?: string;
  telegramUserId: string;
  receivedAt?: string | null;
  riskLevel?: string;
  flagMessages?: string[];
  extractedAmountText?: string;
  extractedRef?: string;
}): string {
  const riskFa: Record<string, string> = {
    critical: '🔴 بحرانی',
    high: '🟠 بالا',
    medium: '🟡 متوسط',
    low: '🟢 عادی (همچنان نیازمند تأیید بانکی)',
  };
  const lines = [
    '🧾 <b>رسید جدید ثبت شد (وضعیت: pending_verification)</b>',
    '',
    `شماره سفارش: <b>${esc(params.orderCode)}</b>`,
  ];
  if (params.customerName) lines.push(`👤 مشتری: ${esc(params.customerName)}`);
  if (params.phone) lines.push(`📞 تماس: ${esc(params.phone)}`);
  if (params.total != null) lines.push(`💰 مبلغ سفارش: <b>${fmtPrice(params.total)}</b>`);
  if (params.extractedAmountText) lines.push(`🔎 مبلغ خوانده‌شده (کمکی): ${esc(params.extractedAmountText)}`);
  if (params.extractedRef) lines.push(`🔖 مرجع استخراج‌شده (کمکی): <code>${esc(params.extractedRef)}</code>`);
  if (params.riskLevel) lines.push(`🛡 سطح ریسک اولیه: <b>${riskFa[params.riskLevel] || esc(params.riskLevel)}</b>`);
  if (Array.isArray(params.flagMessages) && params.flagMessages.length > 0) {
    lines.push('⚠️ هشدارها:');
    for (const msg of params.flagMessages.slice(0, 3)) {
      lines.push(`• ${esc(msg).slice(0, 140)}`);
    }
  }
  lines.push(
    `💬 تلگرام: ${params.telegramUsername ? `@${esc(params.telegramUsername)}` : `شناسه ${esc(params.telegramUserId)}`}`,
    `🕒 زمان ارسال: ${esc(fmtTehranDate(params.receivedAt))}`,
    '',
    '🔐 <b>رسید مشتری اثبات واریز نیست.</b> فقط پس از بررسی موجودی واقعی حساب بانکی فروشگاه در پنل مدیریت تأیید کنید.'
  );
  return lines.join('\n').slice(0, 1020);
}

export function buildAdminReceiptRejectedMessage(params: {
  orderCode: string;
  customerName?: string;
  reason: string;
}): string {
  return [
    '❌ <b>رسید پرداخت توسط مدیریت رد شد</b>',
    '',
    `🧾 شماره سفارش: <b>${esc(params.orderCode)}</b>`,
    params.customerName ? `👤 مشتری: ${esc(params.customerName)}` : '',
    `📝 دلیل رد: ${esc(params.reason)}`,
    `🕒 زمان: ${esc(fmtTehranDate())}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildAdminSlaAlertMessage(params: {
  level: 'warning_20h' | 'overdue_24h';
  orderCode: string;
  customerName?: string;
  phone?: string;
  total?: number;
  paidAt: string;
  elapsedHours: number;
}): string {
  const isOverdue = params.level === 'overdue_24h';
  const lines = [
    isOverdue
      ? '🚨 <b>هشدار فوری: تأخیر ارسال بیش از ۲۴ ساعت!</b>'
      : '⚠️ <b>هشدار نزدیک‌شدن به مهلت ارسال ۲۴ ساعته (گذشت ۲۰ ساعت)</b>',
    '',
    `🧾 شماره سفارش: <b>${esc(params.orderCode)}</b>`,
  ];
  if (params.customerName) lines.push(`👤 مشتری: ${esc(params.customerName)}`);
  if (params.phone) lines.push(`📞 تماس: ${esc(params.phone)}`);
  if (params.total != null) lines.push(`💰 مبلغ: <b>${fmtPrice(params.total)}</b>`);
  lines.push(
    `✅ زمان تأیید پرداخت: ${esc(fmtTehranDate(params.paidAt))}`,
    `⏱ زمان سپری‌شده: <b>${esc(Math.floor(params.elapsedHours))} ساعت</b>`,
    '',
    isOverdue
      ? '❗ سفارش هنوز تحویل شرکت حمل نشده و کد رهگیری ثبت نشده است. لطفاً فوراً پیگیری و ثبت کنید.'
      : '📌 کمتر از ۴ ساعت تا پایان تعهد ارسال ۲۴ ساعته باقی مانده است. پس از تحویل واقعی، کد رهگیری را در پنل ثبت کنید.'
  );
  return lines.join('\n');
}

export function buildAdminSystemErrorMessage(params: {
  context: string;
  orderCode?: string;
  detail: string;
}): string {
  const lines = [
    '🛑 <b>خطای بحرانی در سیستم سفارش و پرداخت تلگرامی</b>',
    '',
    `بخش: <b>${esc(params.context)}</b>`,
  ];
  if (params.orderCode) lines.push(`🧾 شماره سفارش: <b>${esc(params.orderCode)}</b>`);
  lines.push(`جزئیات: ${esc(params.detail)}`, `🕒 زمان: ${esc(fmtTehranDate())}`);
  return lines.join('\n');
}

// -----------------------------------------------------------------------------
// Telegram Bot API Low-Level Calls
// -----------------------------------------------------------------------------
async function tgCall(
  token: string,
  method: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; messageId?: number; messageIds?: number[]; result?: unknown; error?: string }> {
  let lastErr = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${API}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        description?: string;
        result?: unknown;
      };
      if (res.ok && data.ok === true) {
        if (typeof data.result === 'boolean') {
          return { ok: true, result: data.result };
        }
        const rawResult = data.result;
        const singleId =
          rawResult && typeof rawResult === 'object' && !Array.isArray(rawResult)
            ? (rawResult as { message_id?: unknown }).message_id
            : undefined;
        const ids: number[] = Array.isArray(rawResult)
          ? rawResult
              .map((item) =>
                item && typeof item === 'object' ? (item as { message_id?: unknown }).message_id : undefined
              )
              .filter((id): id is number => typeof id === 'number' && Number.isFinite(id))
          : typeof singleId === 'number' && Number.isFinite(singleId)
            ? [singleId]
            : [];
        if (ids.length > 0) {
          return { ok: true, messageId: ids[0], messageIds: ids, result: rawResult };
        }
        return { ok: true, result: rawResult };
      }
      lastErr = data?.description || `http_${res.status}`;
      if (res.status < 500 && res.status !== 429) return { ok: false, error: lastErr };
    } catch (e) {
      lastErr = e instanceof Error ? e.message : 'network_error';
    }
    await new Promise((r) => setTimeout(r, 700));
  }
  return { ok: false, error: lastErr };
}

export async function tgSendText(
  token: string,
  chatId: string | number,
  text: string,
  replyMarkup?: TelegramInlineKeyboardMarkup
): Promise<{ ok: boolean; messageId?: number; messageIds?: number[]; error?: string; plain?: boolean }> {
  const body = String(text).slice(0, 4000);
  const html = await tgCall(token, 'sendMessage', {
    chat_id: chatId,
    text: body,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
  if (html.ok) return html;

  const plain = body.replace(/<[^>]+>/g, '').slice(0, 4000);
  const res = await tgCall(token, 'sendMessage', {
    chat_id: chatId,
    text: plain,
    disable_web_page_preview: true,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
  return res.ok
    ? { ok: true, messageId: res.messageId, messageIds: res.messageIds, plain: true }
    : { ok: false, error: html.error || res.error };
}

export async function tgAnswerCallbackQuery(
  token: string,
  callbackQueryId: string,
  text?: string,
  showAlert = false
): Promise<{ ok: boolean; error?: string }> {
  return tgCall(token, 'answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    ...(text ? { text: String(text).slice(0, 190) } : {}),
    ...(showAlert ? { show_alert: true } : {}),
  });
}

export async function tgEditMessageReplyMarkup(
  token: string,
  chatId: string | number,
  messageId: number,
  replyMarkup?: TelegramInlineKeyboardMarkup
): Promise<{ ok: boolean; error?: string }> {
  return tgCall(token, 'editMessageReplyMarkup', {
    chat_id: chatId,
    message_id: messageId,
    reply_markup: replyMarkup || { inline_keyboard: [] },
  });
}

export async function tgSendPhotoBuffer(
  token: string,
  chatId: string | number,
  buffer: Buffer,
  filename: string,
  mimeType: string,
  caption: string,
  replyMarkup?: TelegramInlineKeyboardMarkup
): Promise<{ ok: boolean; messageId?: number; error?: string }> {
  try {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('photo', new Blob([new Uint8Array(buffer)], { type: mimeType || 'image/jpeg' }), filename);
    if (caption) {
      form.append('caption', String(caption).slice(0, 1024));
      form.append('parse_mode', 'HTML');
    }
    if (replyMarkup) {
      form.append('reply_markup', JSON.stringify(replyMarkup));
    }
    const res = await fetch(`${API}/bot${token}/sendPhoto`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(20000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: { message_id?: number };
    };
    if (res.ok && data.ok && typeof data.result?.message_id === 'number') {
      return { ok: true, messageId: data.result.message_id };
    }
    return { ok: false, error: data.description || `http_${res.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'network_error' };
  }
}

export async function tgGetMe(token: string): Promise<{
  ok: boolean;
  id?: number;
  username?: string;
  firstName?: string;
  error?: string;
}> {
  try {
    const res = await fetch(`${API}/bot${token}/getMe`, { signal: AbortSignal.timeout(10000) });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: { id?: number; username?: string; first_name?: string };
    };
    if (res.ok && data.ok && data.result) {
      return {
        ok: true,
        id: data.result.id,
        username: data.result.username || '',
        firstName: data.result.first_name || '',
      };
    }
    return { ok: false, error: data.description || `http_${res.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'network_error' };
  }
}

export async function tgGetChatMember(
  token: string,
  chatId: string | number,
  userId: string | number
): Promise<{ ok: boolean; status?: string; isAdmin?: boolean; error?: string }> {
  const res = await tgCall(token, 'getChatMember', {
    chat_id: chatId,
    user_id: userId,
  });
  if (!res.ok) {
    return { ok: false, error: res.error };
  }
  const d = res.result as { status?: string } | undefined;
  const status = String(d?.status || '').toLowerCase();
  return {
    ok: true,
    status,
    isAdmin: status === 'creator' || status === 'administrator',
  };
}

export async function tgGetWebhookInfo(token: string): Promise<{
  ok: boolean;
  url?: string;
  hasCustomCertificate?: boolean;
  pendingUpdateCount?: number;
  lastErrorDate?: number | null;
  lastErrorMessage?: string | null;
  maxConnections?: number | null;
  error?: string;
}> {
  try {
    const res = await fetch(`${API}/bot${token}/getWebhookInfo`, { signal: AbortSignal.timeout(10000) });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: {
        url?: string;
        has_custom_certificate?: boolean;
        pending_update_count?: number;
        last_error_date?: number;
        last_error_message?: string;
        max_connections?: number;
      };
    };
    if (res.ok && data.ok && data.result) {
      return {
        ok: true,
        url: data.result.url || '',
        hasCustomCertificate: Boolean(data.result.has_custom_certificate),
        pendingUpdateCount: Number(data.result.pending_update_count || 0),
        lastErrorDate: data.result.last_error_date || null,
        lastErrorMessage: data.result.last_error_message || null,
        maxConnections: data.result.max_connections || null,
      };
    }
    return { ok: false, error: data.description || `http_${res.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'network_error' };
  }
}

export async function tgSetWebhook(
  token: string,
  webhookUrl: string,
  secretToken: string
): Promise<{ ok: boolean; description?: string; error?: string }> {
  try {
    const res = await fetch(`${API}/bot${token}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: webhookUrl,
        secret_token: secretToken,
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: false,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
    };
    if (res.ok && data.ok) {
      return { ok: true, description: data.description || 'Webhook set' };
    }
    return { ok: false, error: data.description || `http_${res.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'network_error' };
  }
}

export interface TelegramUpdate {
  update_id?: number;
  callback_query?: {
    id?: string;
    from?: { id?: number; is_bot?: boolean; username?: string; first_name?: string };
    message?: {
      message_id?: number;
      chat?: { id?: number; type?: string };
    };
    data?: string;
  };
  message?: {
    message_id?: number;
    from?: { id?: number; is_bot?: boolean; username?: string; first_name?: string };
    chat?: { id?: number; type?: string };
    text?: string;
    caption?: string;
    photo?: Array<{ file_id?: string; file_size?: number; width?: number; height?: number }>;
    document?: { file_id?: string; file_name?: string; mime_type?: string; file_size?: number };
  };
}

export async function tgDeleteWebhook(
  token: string,
  dropPendingUpdates = false
): Promise<{ ok: boolean; description?: string; error?: string }> {
  try {
    const res = await fetch(`${API}/bot${token}/deleteWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ drop_pending_updates: dropPendingUpdates }),
      signal: AbortSignal.timeout(15000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
    };
    if (res.ok && data.ok) {
      return { ok: true, description: data.description || 'Webhook deleted' };
    }
    return { ok: false, error: data.description || `http_${res.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'network_error' };
  }
}

export async function tgGetUpdates(
  token: string,
  offset?: number,
  timeoutSec = 25,
  allowedUpdates: string[] = ['message', 'callback_query'],
  abortSignal?: AbortSignal
): Promise<{ ok: boolean; updates: TelegramUpdate[]; error?: string; conflict?: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), (timeoutSec + 10) * 1000);
  const onParentAbort = () => controller.abort(abortSignal?.reason);
  if (abortSignal) {
    if (abortSignal.aborted) {
      clearTimeout(timer);
      return { ok: false, updates: [], error: 'aborted' };
    }
    abortSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  try {
    const body: Record<string, unknown> = {
      timeout: timeoutSec,
      limit: 50,
      allowed_updates: allowedUpdates,
    };
    if (typeof offset === 'number' && Number.isFinite(offset)) {
      body.offset = offset;
    }
    const res = await fetch(`${API}/bot${token}/getUpdates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: TelegramUpdate[];
    };
    if (res.ok && data.ok && Array.isArray(data.result)) {
      return { ok: true, updates: data.result };
    }
    return {
      ok: false,
      updates: [],
      conflict: res.status === 409,
      error: data.description || `http_${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      updates: [],
      error: err instanceof Error ? err.message : 'network_error',
    };
  } finally {
    clearTimeout(timer);
    if (abortSignal) {
      abortSignal.removeEventListener('abort', onParentAbort);
    }
  }
}

export async function tgDownloadFile(
  token: string,
  fileId: string,
  maxBytes = 5 * 1024 * 1024
): Promise<{ ok: boolean; buffer?: Buffer; filePath?: string; error?: string }> {
  try {
    const metaRes = await fetch(
      `${API}/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`,
      { signal: AbortSignal.timeout(10000) }
    );
    const meta = (await metaRes.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: { file_path?: string; file_size?: number };
    };
    if (!metaRes.ok || !meta.ok || !meta.result?.file_path) {
      return { ok: false, error: meta.description || 'telegram_getfile_failed' };
    }
    if (typeof meta.result.file_size === 'number' && meta.result.file_size > maxBytes) {
      return { ok: false, error: 'file_too_large' };
    }

    const fileRes = await fetch(`${API}/file/bot${token}/${meta.result.file_path}`, {
      signal: AbortSignal.timeout(20000),
    });
    if (!fileRes.ok) {
      return { ok: false, error: `telegram_download_http_${fileRes.status}` };
    }
    const contentLength = Number(fileRes.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      return { ok: false, error: 'file_too_large' };
    }
    const arrBuf = await fileRes.arrayBuffer();
    if (arrBuf.byteLength > maxBytes) {
      return { ok: false, error: 'file_too_large' };
    }
    return {
      ok: true,
      buffer: Buffer.from(arrBuf),
      filePath: meta.result.file_path,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'network_error' };
  }
}

/**
 * ارسال پیام به ربات تلگرام موجود NOVA SPORT:
 * - چند عکس -> sendMediaGroup (+ ارسال جزئیات یا دکمه‌های اقدام در پیام بعدی)
 * - یک عکس -> sendPhoto (با reply_markup در صورت عدم وجود extra)
 * - بدون عکس -> sendMessage
 */
export async function sendTelegram({
  token,
  chatId,
  caption,
  extra = '',
  imageUrls = [],
  replyMarkup,
  actionPromptText = '📌 <b>مدیریت درخواست سفارش:</b> لطفاً موجودی سایز درخواستی را بررسی و تصمیم خود را ثبت کنید:',
}: {
  token: string;
  chatId: string;
  caption: string;
  extra?: string;
  imageUrls?: string[];
  replyMarkup?: TelegramInlineKeyboardMarkup;
  actionPromptText?: string;
}): Promise<{ ok: boolean; method?: string; messageId?: number; messageIds?: number[]; notes?: string; error?: string }> {
  const notes: string[] = [];
  const validPhotos = imageUrls.filter((u) => /^https?:\/\//i.test(u)).slice(0, 10);

  if (validPhotos.length > 1) {
    const media = validPhotos.map((url, idx) => ({
      type: 'photo',
      media: url,
      ...(idx === 0 ? { caption: String(caption).slice(0, 1024), parse_mode: 'HTML' } : {}),
    }));
    const group = await tgCall(token, 'sendMediaGroup', {
      chat_id: chatId,
      media,
    });
    if (group.ok) {
      const allIds = [...(group.messageIds || [])];
      if (extra) {
        const details = await tgSendText(token, chatId, extra, replyMarkup);
        if (details.ok && details.messageId) allIds.push(details.messageId);
        else if (!details.ok) notes.push(`details: ${details.error}`);
      } else if (replyMarkup) {
        const actionMsg = await tgSendText(token, chatId, actionPromptText, replyMarkup);
        if (actionMsg.ok && actionMsg.messageId) allIds.push(actionMsg.messageId);
        else if (!actionMsg.ok) notes.push(`actions: ${actionMsg.error}`);
      }
      return {
        ok: true,
        method: 'sendMediaGroup',
        messageId: group.messageId,
        messageIds: allIds,
        notes: notes.join(' | '),
      };
    }
    notes.push(`mediaGroup: ${group.error}`);
  }

  if (validPhotos.length >= 1) {
    const photo = await tgCall(token, 'sendPhoto', {
      chat_id: chatId,
      photo: validPhotos[0],
      caption: String(caption).slice(0, 1024),
      parse_mode: 'HTML',
      ...(!extra && replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    if (photo.ok) {
      const allIds = [...(photo.messageIds || [])];
      if (extra) {
        const details = await tgSendText(token, chatId, extra, replyMarkup);
        if (details.ok && details.messageId) allIds.push(details.messageId);
        else if (!details.ok) notes.push(`details: ${details.error}`);
      }
      return {
        ok: true,
        method: 'sendPhoto',
        messageId: photo.messageId,
        messageIds: allIds,
        notes: notes.join(' | '),
      };
    }
    notes.push(`photo: ${photo.error}`);
  }

  const text = [caption, extra].filter(Boolean).join('\n\n');
  const msg = await tgSendText(token, chatId, text, replyMarkup);
  if (msg.ok) {
    return {
      ok: true,
      method: 'sendMessage',
      messageId: msg.messageId,
      messageIds: msg.messageIds,
      notes: notes.join(' | '),
    };
  }

  return {
    ok: false,
    error: [notes.join(' | '), msg.error].filter(Boolean).join(' | ') || 'telegram_send_failed',
  };
}
