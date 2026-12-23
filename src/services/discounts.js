import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  limit,
  Timestamp,
  serverTimestamp,
} from 'firebase/firestore';
import { db, OperationType, handleFirestoreError } from '@/lib/firebase';
import { parseTomanOrThrow } from '@/lib/currency';

const COLLECTION = 'discountCodes';
const META_COLLECTION = 'discountAdminMeta';
const CODE_RE = /^[A-Z0-9_\-]{2,40}$/;

function toAsciiDigits(input) {
  const map = {
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
    '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
    '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  };
  return String(input || '').replace(/[۰-۹٠-٩]/g, (ch) => map[ch] || ch);
}

function normalizeCode(raw) {
  return toAsciiDigits(String(raw || '')).trim().toUpperCase();
}

function toTimestampOrNull(value) {
  if (!value) return null;
  if (value instanceof Timestamp) return value;
  const ms = Date.parse(String(value));
  if (!Number.isFinite(ms)) return null;
  return Timestamp.fromMillis(ms);
}

function toIsoOrNull(val) {
  if (!val) return null;
  if (typeof val?.toDate === 'function') return val.toDate().toISOString();
  const ms = Date.parse(String(val));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function fromFirestore(snap, note = '') {
  const d = snap.data() || {};
  return {
    id: snap.id,
    code: d.code || snap.id,
    percent: Number(d.percent || 0),
    min_total: Number(d.minTotal || 0),
    minTotal: Number(d.minTotal || 0),
    active: d.active !== false,
    start_at: toIsoOrNull(d.startAt),
    startAt: toIsoOrNull(d.startAt),
    expires_at: toIsoOrNull(d.expiresAt),
    expiresAt: toIsoOrNull(d.expiresAt),
    usage_limit: Number(d.usageLimit || 0),
    usageLimit: Number(d.usageLimit || 0),
    usage_count: Number(d.usageCount || 0),
    usageCount: Number(d.usageCount || 0),
    lastOrderId: d.lastOrderId || '',
    note: note || '',
    createdAt: toIsoOrNull(d.createdAt),
    updatedAt: toIsoOrNull(d.updatedAt),
  };
}

/**
 * Public / Checkout single-code validation via server route (zero public listing, zero admin notes).
 */
export async function validateDiscountCode(code, subtotal) {
  const cleanCode = normalizeCode(code);
  if (!cleanCode) {
    return { ok: false, message: 'لطفاً کد تخفیف را وارد کنید.' };
  }
  try {
    const res = await fetch('/api/discounts/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: cleanCode,
        subtotal: Math.max(0, Number(subtotal || 0)),
      }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(data.ok),
      code: data.code || cleanCode,
      percent: Number(data.percent || 0),
      minTotal: Number(data.minTotal || 0),
      discountAmount: Number(data.discountAmount || 0),
      error: data.error || null,
      message: data.message || (data.ok ? 'کد تخفیف اعمال شد.' : 'کد تخفیف معتبر نیست.'),
    };
  } catch {
    return {
      ok: false,
      error: 'network_error',
      message: 'خطا در بررسی کد تخفیف. لطفاً دوباره تلاش کنید.',
    };
  }
}

/**
 * Admin-only: lists all discount codes + joins private internal notes from /discountAdminMeta.
 */
export async function getAllDiscountCodesAdmin() {
  try {
    const [codesSnap, metaSnap] = await Promise.all([
      getDocs(query(collection(db, COLLECTION), limit(200))),
      getDocs(query(collection(db, META_COLLECTION), limit(200))).catch(() => ({ docs: [] })),
    ]);
    const notesByCode = new Map();
    for (const m of metaSnap.docs) {
      notesByCode.set(m.id, String(m.data()?.note || ''));
    }
    return codesSnap.docs
      .map((d) => fromFirestore(d, notesByCode.get(d.id) || ''))
      .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, COLLECTION);
  }
}

function validateDiscountInput(input) {
  const code = normalizeCode(input?.code);
  if (!code || !CODE_RE.test(code)) {
    throw new Error('کد تخفیف باید ۲ تا ۴۰ کاراکتر شامل حروف انگلیسی، اعداد، خط تیره یا زیرخط باشد.');
  }
  const percent = Number(input?.percent);
  if (!Number.isFinite(percent) || percent < 1 || percent > 90) {
    throw new Error('درصد تخفیف باید عددی بین ۱ تا ۹۰ باشد.');
  }
  const minTotal =
    parseTomanOrThrow(input?.min_total ?? input?.minTotal ?? 0, {
      allowEmpty: true,
      allowZero: true,
      fieldLabel: 'حداقل مبلغ سبد',
    }) ?? 0;
  const usageLimit = Math.max(0, Math.floor(Number(input?.usage_limit ?? input?.usageLimit ?? 0) || 0));
  const startAt = toTimestampOrNull(input?.start_at ?? input?.startAt);
  const expiresAt = toTimestampOrNull(input?.expires_at ?? input?.expiresAt);
  if (startAt && expiresAt && expiresAt.toMillis() <= startAt.toMillis()) {
    throw new Error('تاریخ انقضا باید بعد از تاریخ شروع اعتبار باشد.');
  }
  const note = String(input?.note || '').trim().slice(0, 300);
  return {
    code,
    percent: Math.round(percent),
    minTotal,
    usageLimit,
    startAt,
    expiresAt,
    active: input?.active !== false,
    note,
  };
}

export async function createDiscountCode(input) {
  const clean = validateDiscountInput(input);
  const ref = doc(db, COLLECTION, clean.code);
  const path = `${COLLECTION}/${clean.code}`;
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      throw new Error(`کد تخفیف «${clean.code}» قبلاً ثبت شده است.`);
    }
    const payload = {
      code: clean.code,
      percent: clean.percent,
      minTotal: clean.minTotal,
      active: clean.active,
      startAt: clean.startAt,
      expiresAt: clean.expiresAt,
      usageLimit: clean.usageLimit,
      usageCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(ref, payload);
    if (clean.note) {
      await setDoc(doc(db, META_COLLECTION, clean.code), {
        code: clean.code,
        note: clean.note,
        updatedAt: serverTimestamp(),
      });
    }
    const fresh = await getDoc(ref);
    return fromFirestore(fresh, clean.note);
  } catch (error) {
    if (error instanceof Error && error.message.includes('قبلاً ثبت شده')) throw error;
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateDiscountCode(code, input) {
  const cleanCode = normalizeCode(code);
  const clean = validateDiscountInput({ ...input, code: cleanCode });
  const ref = doc(db, COLLECTION, cleanCode);
  const path = `${COLLECTION}/${cleanCode}`;
  try {
    await updateDoc(ref, {
      percent: clean.percent,
      minTotal: clean.minTotal,
      active: clean.active,
      startAt: clean.startAt,
      expiresAt: clean.expiresAt,
      usageLimit: clean.usageLimit,
      updatedAt: serverTimestamp(),
    });
    const metaRef = doc(db, META_COLLECTION, cleanCode);
    if (clean.note) {
      await setDoc(metaRef, {
        code: cleanCode,
        note: clean.note,
        updatedAt: serverTimestamp(),
      });
    } else {
      await deleteDoc(metaRef).catch(() => {});
    }
    const fresh = await getDoc(ref);
    return fromFirestore(fresh, clean.note);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function toggleDiscountCode(code, active) {
  const cleanCode = normalizeCode(code);
  const path = `${COLLECTION}/${cleanCode}`;
  try {
    await updateDoc(doc(db, COLLECTION, cleanCode), {
      active: Boolean(active),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteDiscountCode(code) {
  const cleanCode = normalizeCode(code);
  const path = `${COLLECTION}/${cleanCode}`;
  try {
    await deleteDoc(doc(db, COLLECTION, cleanCode));
    await deleteDoc(doc(db, META_COLLECTION, cleanCode)).catch(() => {});
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export const discountsService = {
  validateDiscountCode,
  getAllDiscountCodesAdmin,
  createDiscountCode,
  updateDiscountCode,
  toggleDiscountCode,
  deleteDiscountCode,
};
