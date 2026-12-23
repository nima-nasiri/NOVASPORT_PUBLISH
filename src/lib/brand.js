// NOVA SPORT brand configuration
import { toAsciiDigits as asciiDigits, formatToman } from '@/lib/currency';

export const BRAND = {
  name: 'NOVA SPORT',
  nova: 'NOVA',
  sport: 'SPORT',
  phone: '09155834117',
  phoneIntl: '989155834117',
  instagramId: 'novasport_shop',
  instagram: 'https://www.instagram.com/novasport_shop/',
  telegramChannel: 'https://t.me/+tEpw7N_Ts-dkMjdk',
};

export const STATUS_LABELS = {
  awaiting_admin_confirmation: 'در انتظار تأیید موجودی مدیر',
  rejected: 'رد شده توسط مدیریت',
  awaiting_payment: 'تأیید موجودی — در انتظار واریز',
  payment_under_review: 'رسید دریافت شد (در حال بررسی)',
  payment_rejected: 'رسید رد شده — در انتظار رسید جدید',
  paid: 'پرداخت تأیید شده',
  ready_for_shipping: 'آماده ارسال',
  expired: 'منقضی‌شده',
  new: 'در انتظار تأیید مدیر',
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
  // سازگاری با سفارش‌های قدیمی
  sent: 'در حال ارسال',
  completed: 'تحویل‌شده',
};

export function normalizeOrderStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'new') return 'awaiting_admin_confirmation';
  if (s === 'canceled') return 'cancelled';
  if (s === 'shipped') return 'handed_to_carrier';
  if (s === 'shipping' || s === 'sent') return 'in_transit';
  if (s === 'completed') return 'delivered';
  if (s === 'processing' || s === 'preparing' || s === 'confirmed') return 'ready_for_shipping';
  return s || 'awaiting_admin_confirmation';
}

export const STATUS_COLORS = {
  awaiting_admin_confirmation: 'text-amber-300 border-amber-400/70 bg-amber-500/10',
  rejected: 'text-sport border-sport bg-sport/10',
  awaiting_payment: 'text-nova border-nova bg-nova/10',
  payment_under_review: 'text-amber-300 border-amber-400 bg-amber-500/10',
  payment_rejected: 'text-sport border-sport bg-sport/10',
  paid: 'text-green-400 border-green-400 bg-green-500/10',
  ready_for_shipping: 'text-emerald-300 border-emerald-400 bg-emerald-500/10',
  expired: 'text-muted-foreground border-border',
  new: 'text-amber-300 border-amber-400/70 bg-amber-500/10',
  confirmed: 'text-nova border-nova',
  preparing: 'text-yellow-400 border-yellow-400',
  processing: 'text-yellow-400 border-yellow-400',
  handed_to_carrier: 'text-purple-400 border-purple-400',
  shipped: 'text-purple-400 border-purple-400',
  in_transit: 'text-blue-400 border-blue-400',
  shipping: 'text-blue-400 border-blue-400',
  delivered: 'text-green-400 border-green-400',
  canceled: 'text-muted-foreground border-border',
  cancelled: 'text-muted-foreground border-border',
  sent: 'text-blue-400 border-blue-400',
  completed: 'text-green-400 border-green-400',
};

export const PAYMENT_LABELS = {
  unpaid: 'در انتظار پرداخت',
  receipt_received: 'رسید دریافت شده',
  under_review: 'در حال بررسی رسید',
  pending_verification: 'در انتظار تأیید واریز بانکی',
  paid: 'پرداخت‌شده',
  rejected: 'رسید رد شده',
  failed: 'پرداخت ناموفق',
  refunded: 'بازپرداخت‌شده',
};

export const PAYMENT_COLORS = {
  unpaid: 'text-sport border-sport',
  receipt_received: 'text-amber-300 border-amber-400 bg-amber-500/10',
  under_review: 'text-amber-300 border-amber-400 bg-amber-500/10',
  pending_verification: 'text-amber-300 border-amber-400 bg-amber-500/10',
  paid: 'text-green-400 border-green-400',
  rejected: 'text-sport border-sport bg-sport/10',
  failed: 'text-yellow-400 border-yellow-400',
  refunded: 'text-muted-foreground border-border',
};

export const SHIPPING_LABELS = {
  post: 'پست جمهوری اسلامی ایران',
  tipax: 'تیپاکس',
};

export const CARRIER_TRACKING_URLS = {
  post: 'https://tracking.post.ir/',
  tipax: 'https://tipaxco.com/tracking',
};

export function getCarrierTrackingUrl(carrier) {
  const c = String(carrier || '').trim().toLowerCase();
  if (c === 'tipax' || c.includes('تیپاکس') || c.includes('tipax')) {
    return CARRIER_TRACKING_URLS.tipax;
  }
  return CARRIER_TRACKING_URLS.post;
}

export const toAsciiDigits = asciiDigits;

export function formatPrice(n) {
  return formatToman(n);
}

const MEASUREMENT_LABEL_ORDER = [
  ['height', 'قد', 'cm'],
  ['weight', 'وزن', 'kg'],
  ['waist', 'دور کمر', 'cm'],
  ['hip', 'دور باسن', 'cm'],
  ['thigh', 'دور ران', 'cm'],
  ['calf', 'دور ساق پا', 'cm'],
  ['leg', 'طول پا', 'cm'],
  ['pantLength', 'قد شلوار', 'cm'],
  ['inseam', 'قد داخل پا', 'cm'],
  ['chest', 'دور سینه', 'cm'],
  ['bust', 'دور سینه', 'cm'],
  ['underbust', 'دور زیر سینه', 'cm'],
  ['arm', 'دور بازو', 'cm'],
  ['shoulder', 'عرض شانه', 'cm'],
  ['sleeve', 'طول آستین', 'cm'],
  ['length', 'قد لباس', 'cm'],
];

export function formatMeasurements(m) {
  if (!m) return '';
  if (typeof m === 'string') return m.trim();
  if (typeof m !== 'object') return '';
  const parts = [];
  const seenLabels = new Set();
  const seenKeys = new Set();
  for (const [key, label, unit] of MEASUREMENT_LABEL_ORDER) {
    const val = m[key];
    seenKeys.add(key);
    if (val != null && val !== '' && !seenLabels.has(label)) {
      parts.push(`${label} ${asciiDigits(String(val)).trim()} ${unit}`);
      seenLabels.add(label);
    }
  }
  for (const [k, v] of Object.entries(m)) {
    if (!seenKeys.has(k) && v != null && v !== '') {
      parts.push(`${k} ${asciiDigits(String(v)).trim()}`);
    }
  }
  return parts.join(' / ');
}

export function hasNumericMeasurements(m) {
  if (!m) return false;
  if (typeof m === 'string') {
    const ascii = asciiDigits(m).trim();
    return ascii.length >= 2 && /\d/.test(ascii);
  }
  if (typeof m === 'object') {
    return Object.values(m).some((v) => {
      if (v === '' || v == null) return false;
      const n = Number(asciiDigits(String(v)).replace(/[٬,،]/g, '.'));
      return Number.isFinite(n) && n > 0;
    });
  }
  return false;
}