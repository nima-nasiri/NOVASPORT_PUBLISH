import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  serverTimestamp,
} from 'firebase/firestore';
import {
  db,
  OperationType,
  handleFirestoreError,
  fetchPublicFirestoreDocViaProxy,
  isFirestoreOfflineError,
} from '@/lib/firebase';
import { parseTomanInput, toAsciiDigits, validateIranPostalCode } from '@/lib/currency';

const SETTINGS_COLLECTION = 'storeSettings';
const MAIN_DOC_ID = 'main';

export const OFFICIAL_TELEGRAM_CHANNEL_URL = 'https://t.me/+tEpw7N_Ts-dkMjdk';

export const DEFAULT_STORE_SETTINGS = Object.freeze({
  store_name: 'NOVA SPORT',
  address: 'مشهد، خیابان سیدرضی، بین سیدرضی ۱۶ و ۱۸',
  postal_code: '',
  phone: '09155834117',
  landline_phone: '',
  support_email: '',
  instagram_id: 'novasport_shop',
  instagram_url: 'https://www.instagram.com/novasport_shop/',
  telegram_channel: OFFICIAL_TELEGRAM_CHANNEL_URL,
  hours: 'شنبه تا پنجشنبه — نوبت صبح ۱۰ تا ۱۴ | نوبت عصر ۱۷ تا ۲۱:۳۰',
  closed_day: 'جمعه — فروشگاه حضوری تعطیل است',
  online_note: 'ثبت سفارش اینترنتی در تمام روزهای هفته، حتی جمعه‌ها، فعال است.',
  post_cost: 0,
  tipax_cost: 0,
  free_shipping_threshold: 0,
  reservation_minutes: 60,
  shipping_note:
    'ارسال به سراسر ایران با پست جمهوری اسلامی ایران یا تیپاکس انجام می‌شود. هزینه ارسال بر عهده مشتری است و پیش از پرداخت نهایی مشخص می‌شود. سفارش پس از تأیید پرداخت حداکثر ظرف ۲۴ ساعت کاری به شرکت حمل تحویل داده می‌شود و کد رهگیری در بخش پیگیری سفارش ثبت خواهد شد.',
  payment_note:
    'پرداخت فعلی به‌صورت کارت‌به‌کارت و با تأیید دستی مدیر انجام می‌شود. اطلاعات کارت تنها پس از بررسی و تأیید موجودی توسط مدیر ارسال می‌گردد؛ سپس رسید واریز را بارگذاری می‌کنید. پرداخت در محل فعال نیست.',
  return_policy:
    'مطابق ماده ۳۷ قانون تجارت الکترونیکی، مشتری از تاریخ تسلیم کالا حداقل ۷ روز کاری حق انصراف بدون جریمه و بدون نیاز به ارائه دلیل دارد (تنها هزینه بازپس‌فرستادن کالا بر عهده مشتری است)؛ موارد استثنای قانونی مطابق ماده ۳۸ (کالاهای سفارشی، غیرقابل بازگشت از نظر ماهیت و موارد بهداشتی/پلمپ بازشده یا استفاده‌شده) مستثنی است. حق لغو پیش از ارسال و مرجوعی کالای معیوب یا مغایر با سفارش (با هزینه کامل فروشگاه) کاملاً محفوظ است. تعویض سایز مستقیم فعلاً انجام نمی‌شود و این موضوع هیچ حق قانونی را محدود نمی‌کند.',
  support_note:
    'پاسخگویی، پیگیری سفارش و رسیدگی به شکایات از طریق تلفن فروشگاه، اینستاگرام و کانال تلگرام در ساعات کاری (شنبه تا پنجشنبه ۱۰ تا ۱۴ و ۱۷ تا ۲۱:۳۰) انجام می‌شود.',
  hero_image: '',
  hero_image_public_id: '',
});

function isLegacyWhatsAppUrl(url) {
  return /(^https?:\/\/)?(wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com|whatsapp\.com)\b/i.test(
    String(url || '').trim()
  );
}

function resolveTelegramChannelUrl(data) {
  const candidate = String(data?.telegramChannelUrl || data?.telegram_channel || '').trim();
  if (candidate && !isLegacyWhatsAppUrl(candidate)) return candidate;
  return DEFAULT_STORE_SETTINGS.telegram_channel;
}

function sanitizeSupportNote(note) {
  const s = String(note ?? '').trim();
  if (!s) return DEFAULT_STORE_SETTINGS.support_note;
  if (/واتس‌?اپ|واتساپ/i.test(s)) {
    return s.replace(/واتس‌?اپ|واتساپ/gi, 'کانال تلگرام');
  }
  return s;
}

function safeHttpUrl(url, maxLen = 500) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.length > maxLen) {
    throw new Error('آدرس لینک بیش از حد مجاز طولانی است.');
  }
  if (!/^https?:\/\//i.test(s)) {
    throw new Error('آدرس لینک باید با https:// یا http:// شروع شود.');
  }
  return s;
}

function clampString(value, maxLen) {
  return String(value ?? '').trim().slice(0, maxLen);
}

function toNonNegativeNumber(value, fieldLabel = 'مبلغ') {
  const res = parseTomanInput(value, { allowEmpty: true, allowZero: true, fieldLabel });
  if (!res.ok) return 0;
  return res.value ?? 0;
}

function parseStrictTomanSetting(value, fieldLabel) {
  const res = parseTomanInput(value, { allowEmpty: true, allowZero: true, fieldLabel });
  if (!res.ok) {
    throw new Error(res.error);
  }
  return res.value ?? 0;
}

function toReservationMinutes(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_STORE_SETTINGS.reservation_minutes;
  return Math.max(15, Math.min(1440, n));
}

function fromFirestore(data) {
  const telegramChannel = resolveTelegramChannelUrl(data);
  const merged = {
    store_name: data?.storeName || DEFAULT_STORE_SETTINGS.store_name,
    address: data?.address ?? DEFAULT_STORE_SETTINGS.address,
    postal_code: data?.postalCode ?? DEFAULT_STORE_SETTINGS.postal_code,
    phone: data?.phone ?? DEFAULT_STORE_SETTINGS.phone,
    landline_phone: data?.landlinePhone ?? DEFAULT_STORE_SETTINGS.landline_phone,
    support_email: data?.supportEmail ?? DEFAULT_STORE_SETTINGS.support_email,
    instagram_id: data?.instagramId ?? DEFAULT_STORE_SETTINGS.instagram_id,
    instagram_url: data?.instagramUrl ?? DEFAULT_STORE_SETTINGS.instagram_url,
    telegram_channel: telegramChannel,
    hours: data?.hours ?? DEFAULT_STORE_SETTINGS.hours,
    closed_day: data?.closedDay ?? DEFAULT_STORE_SETTINGS.closed_day,
    online_note: data?.onlineNote ?? DEFAULT_STORE_SETTINGS.online_note,
    post_cost: toNonNegativeNumber(data?.postCost ?? DEFAULT_STORE_SETTINGS.post_cost),
    tipax_cost: toNonNegativeNumber(data?.tipaxCost ?? DEFAULT_STORE_SETTINGS.tipax_cost),
    free_shipping_threshold: toNonNegativeNumber(
      data?.freeShippingThreshold ?? DEFAULT_STORE_SETTINGS.free_shipping_threshold
    ),
    reservation_minutes: toReservationMinutes(
      data?.reservationMinutes ?? DEFAULT_STORE_SETTINGS.reservation_minutes
    ),
    shipping_note: data?.shippingNote ?? DEFAULT_STORE_SETTINGS.shipping_note,
    payment_note: data?.paymentNote ?? DEFAULT_STORE_SETTINGS.payment_note,
    return_policy: data?.returnPolicy ?? DEFAULT_STORE_SETTINGS.return_policy,
    support_note: sanitizeSupportNote(data?.supportNote ?? DEFAULT_STORE_SETTINGS.support_note),
    hero_image: data?.heroImage || '',
    hero_image_public_id: data?.heroImagePublicId || '',
  };

  return {
    id: MAIN_DOC_ID,
    ...merged,
    // camelCase aliases
    storeName: merged.store_name,
    postalCode: merged.postal_code,
    landlinePhone: merged.landline_phone,
    supportEmail: merged.support_email,
    instagramId: merged.instagram_id,
    instagramUrl: merged.instagram_url,
    telegramChannelUrl: merged.telegram_channel,
    closedDay: merged.closed_day,
    onlineNote: merged.online_note,
    postCost: merged.post_cost,
    tipaxCost: merged.tipax_cost,
    freeShippingThreshold: merged.free_shipping_threshold,
    reservationMinutes: merged.reservation_minutes,
    shippingNote: merged.shipping_note,
    paymentNote: merged.payment_note,
    returnPolicy: merged.return_policy,
    supportNote: merged.support_note,
    heroImage: merged.hero_image,
    heroImagePublicId: merged.hero_image_public_id,
    updatedAt: data?.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : null,
  };
}

function toFirestorePayload(input) {
  const storeName = clampString(input.store_name ?? input.storeName ?? 'NOVA SPORT', 120);
  if (!storeName) {
    throw new Error('نام فروشگاه الزامی است.');
  }

  const instagramUrl = safeHttpUrl(input.instagram_url ?? input.instagramUrl ?? '', 300);
  const rawChannel = input.telegram_channel ?? input.telegramChannelUrl ?? '';
  const telegramChannelUrl = safeHttpUrl(
    isLegacyWhatsAppUrl(rawChannel) ? DEFAULT_STORE_SETTINGS.telegram_channel : rawChannel,
    300
  );
  const heroImage = safeHttpUrl(input.hero_image ?? input.heroImage ?? '', 500);
  const rawPostal = toAsciiDigits(String(input.postal_code ?? input.postalCode ?? '')).replace(/[\s\-_]+/g, '');
  if (rawPostal) {
    const pCheck = validateIranPostalCode(rawPostal);
    if (!pCheck.ok) {
      throw new Error(pCheck.error);
    }
  }
  const supportEmail = clampString(input.support_email ?? input.supportEmail ?? '', 160).toLowerCase();
  if (supportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail)) {
    throw new Error('ایمیل پشتیبانی معتبر نیست.');
  }
  const landlinePhone = toAsciiDigits(clampString(input.landline_phone ?? input.landlinePhone ?? '', 30));

  return {
    storeName,
    address: clampString(input.address, 400),
    postalCode: rawPostal,
    phone: clampString(input.phone, 30),
    landlinePhone,
    supportEmail,
    instagramId: clampString(input.instagram_id ?? input.instagramId, 80),
    instagramUrl,
    telegramChannelUrl,
    hours: clampString(input.hours, 300),
    closedDay: clampString(input.closed_day ?? input.closedDay, 200),
    onlineNote: clampString(input.online_note ?? input.onlineNote, 400),
    postCost: parseStrictTomanSetting(input.post_cost ?? input.postCost, 'هزینه پست'),
    tipaxCost: parseStrictTomanSetting(input.tipax_cost ?? input.tipaxCost, 'هزینه تیپاکس'),
    freeShippingThreshold: parseStrictTomanSetting(
      input.free_shipping_threshold ?? input.freeShippingThreshold,
      'حداقل مبلغ ارسال رایگان'
    ),
    reservationMinutes: toReservationMinutes(
      input.reservation_minutes ?? input.reservationMinutes
    ),
    shippingNote: clampString(input.shipping_note ?? input.shippingNote, 1500),
    paymentNote: clampString(input.payment_note ?? input.paymentNote, 1500),
    returnPolicy: clampString(input.return_policy ?? input.returnPolicy, 2000),
    supportNote: clampString(sanitizeSupportNote(input.support_note ?? input.supportNote), 1000),
    heroImage,
    heroImagePublicId: clampString(
      input.hero_image_public_id ?? input.heroImagePublicId,
      200
    ),
    updatedAt: serverTimestamp(),
  };
}

/**
 * Fetches storeSettings/main directly from Firestore (with same-origin REST proxy
 * fallback if WebChannel long-polling stalls behind a buffered proxy).
 */
export async function getStoreSettings() {
  const path = `${SETTINGS_COLLECTION}/${MAIN_DOC_ID}`;
  try {
    const ref = doc(db, SETTINGS_COLLECTION, MAIN_DOC_ID);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      return {
        exists: false,
        data: fromFirestore({}),
      };
    }
    return {
      exists: true,
      data: fromFirestore(snap.data()),
    };
  } catch (error) {
    if (isFirestoreOfflineError(error)) {
      const restRes = await fetchPublicFirestoreDocViaProxy(path, 8000);
      if (restRes.ok) {
        if (!restRes.exists) {
          return {
            exists: false,
            data: fromFirestore({}),
          };
        }
        return {
          exists: true,
          data: fromFirestore(restRes.data || {}),
        };
      }
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

/**
 * Saves storeSettings/main in Firestore (admin-only per firestore.rules).
 */
export async function saveStoreSettings(input) {
  const path = `${SETTINGS_COLLECTION}/${MAIN_DOC_ID}`;
  const payload = toFirestorePayload(input);
  try {
    const ref = doc(db, SETTINGS_COLLECTION, MAIN_DOC_ID);
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, payload);
    }
    const fresh = await getDoc(ref);
    return fromFirestore(fresh.exists() ? fresh.data() : payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export const settingsService = {
  DEFAULT_STORE_SETTINGS,
  getStoreSettings,
  saveStoreSettings,
};
