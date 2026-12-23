// ابزار رسمی استانداردسازی قیمت (تومان) و اعتبارسنجی کد پستی ۱۰ رقمی ایران در NOVA SPORT

const DIGIT_MAP = {
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
};

export const MAX_TOMAN_AMOUNT = 10_000_000_000;

export function toAsciiDigits(input) {
  return String(input ?? '').replace(/[۰-۹٠-٩]/g, (ch) => DIGIT_MAP[ch] || ch);
}

/**
 * پارس استاندارد و بدون خطای مبلغ به تومان (عدد صحیح).
 * ورودی‌های معتبر:
 *  - 2950 -> 2950
 *  - "2,950" / "2،950" / "۲٬۹۵۰" -> 2950
 *  - "2.950" -> 2950 (نقطه به عنوان جداکننده سه‌رقمی هزارگان)
 *  - "2.950.000" / "2,950,000" / "۲٬۹۵۰٬۰۰۰" -> 2950000
 *  - "2 950 000 تومان" -> 2950000
 * ورودی‌های نامعتبر (مانند 2.95 یا 2.5 یا حروف): خطای شفاف برمی‌گرداند و هرگز بی‌صدا گرد/حذف نمی‌کند.
 */
export function parseTomanInput(
  raw,
  { allowEmpty = false, allowZero = true, fieldLabel = 'مبلغ' } = {}
) {
  if (raw === '' || raw === null || raw === undefined) {
    if (allowEmpty) return { ok: true, value: null };
    return { ok: false, error: `${fieldLabel} را به تومان وارد کنید.` };
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) {
      return { ok: false, error: `${fieldLabel} باید عدد صحیح و غیرمنفی به تومان باشد.` };
    }
    if (!Number.isInteger(raw)) {
      return {
        ok: false,
        error: `${fieldLabel} باید عدد صحیح به تومان باشد (اعداد اعشاری مجاز نیستند).`,
      };
    }
    if (!allowZero && raw === 0) {
      return { ok: false, error: `${fieldLabel} باید بیشتر از صفر تومان باشد.` };
    }
    if (raw > MAX_TOMAN_AMOUNT) {
      return { ok: false, error: `${fieldLabel} از سقف مجاز بیشتر است.` };
    }
    return { ok: true, value: raw };
  }

  let s = toAsciiDigits(String(raw))
    .replace(/تومان|تومن|ریال|IRT|TMN/gi, '')
    .replace(/[\s\u00A0\u200C\u200F_]+/g, '')
    .trim();

  if (!s) {
    if (allowEmpty) return { ok: true, value: null };
    return { ok: false, error: `${fieldLabel} را به تومان وارد کنید.` };
  }

  if (s.startsWith('-')) {
    return { ok: false, error: `${fieldLabel} نمی‌تواند منفی باشد.` };
  }

  // حذف جداکننده‌های کامای انگلیسی/فارسی/عربی
  const noCommas = s.replace(/[,،٬]/g, '');

  let digitsOnly = noCommas;
  if (noCommas.includes('.')) {
    // نقطه فقط زمانی پذیرفته می‌شود که دقیقاً الگوی جداکننده سه‌رقمی هزارگان باشد (مثل 2.950 یا 2.950.000)
    if (/^\d{1,3}(\.\d{3})+$/.test(noCommas)) {
      digitsOnly = noCommas.replace(/\./g, '');
    } else {
      return {
        ok: false,
        error: `${fieldLabel} باید عدد صحیح به تومان باشد. برای جداکردن سه‌رقمی از کاما یا فرمت کامل هزارگان (مثلاً 2,950,000 یا 2.950.000) استفاده کنید.`,
      };
    }
  }

  if (!/^\d+$/.test(digitsOnly)) {
    return {
      ok: false,
      error: `${fieldLabel} نامعتبر است؛ لطفاً فقط عدد به تومان وارد کنید (مثلاً 2,950,000).`,
    };
  }

  const value = Number(digitsOnly);
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_TOMAN_AMOUNT) {
    return { ok: false, error: `${fieldLabel} خارج از محدوده مجاز عددی است.` };
  }
  if (!allowZero && value === 0) {
    return { ok: false, error: `${fieldLabel} باید بیشتر از صفر تومان باشد.` };
  }

  return { ok: true, value };
}

export function parseTomanOrThrow(raw, opts = {}) {
  const res = parseTomanInput(raw, opts);
  if (!res.ok) {
    throw new Error(res.error);
  }
  return res.value;
}

/**
 * فرمت استاندارد سه‌رقمی با کامای انگلیسی (مثال: 2950000 -> "2,950,000").
 */
export function formatGroupedNumber(amount) {
  if (amount == null || amount === '' || !Number.isFinite(Number(amount))) return '';
  const n = Math.round(Number(amount));
  return n.toLocaleString('en-US');
}

export function formatTomanNumber(amount) {
  return formatGroupedNumber(amount);
}

export function formatToman(amount) {
  const formatted = formatGroupedNumber(amount);
  if (!formatted) return '—';
  return `${formatted} تومان`;
}

/**
 * فرمت لحظه‌ای مبلغ در فیلد ورودی با حفظ دقیق موقعیت کرسر در ویرایش میانی، حذف و Paste.
 * ارقام فارسی/عربی را به انگلیسی تبدیل می‌کند، جداکننده سه‌رقمی (,) می‌گذارد
 * و موقعیت جدید کرسر را بر اساس تعداد ارقام پیش از کرسر محاسبه می‌کند.
 */
export function formatLiveTomanDraft(rawValue, cursorPos = null) {
  const ascii = toAsciiDigits(String(rawValue ?? ''));
  const safeCursor =
    typeof cursorPos === 'number' && Number.isFinite(cursorPos)
      ? Math.max(0, Math.min(ascii.length, cursorPos))
      : ascii.length;

  let digitsBeforeCursor = 0;
  let allDigits = '';
  for (let i = 0; i < ascii.length; i += 1) {
    const ch = ascii[i];
    if (ch >= '0' && ch <= '9') {
      allDigits += ch;
      if (i < safeCursor) digitsBeforeCursor += 1;
    }
  }

  if (!allDigits) {
    return { formatted: '', digits: '', numericValue: null, nextCursor: 0 };
  }

  // محدود به سقف ۱۱ رقم (تا ۱۰ میلیارد تومان)
  if (allDigits.length > 11) {
    allDigits = allDigits.slice(0, 11);
    digitsBeforeCursor = Math.min(digitsBeforeCursor, allDigits.length);
  }

  // حذف صفرهای اضافی ابتدایی (ضمن حفظ خود «0»)
  let normalized = allDigits;
  if (normalized.length > 1 && normalized.startsWith('0')) {
    const leadingZeros = normalized.match(/^0+/)?.[0].length || 0;
    const stripped = normalized.replace(/^0+/, '');
    if (stripped) {
      normalized = stripped;
      digitsBeforeCursor = Math.max(0, digitsBeforeCursor - Math.min(leadingZeros, digitsBeforeCursor));
    } else {
      normalized = '0';
      digitsBeforeCursor = Math.min(1, digitsBeforeCursor);
    }
  }

  const formatted = normalized.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

  let seenDigits = 0;
  let nextCursor = formatted.length;
  if (digitsBeforeCursor <= 0) {
    nextCursor = 0;
  } else {
    for (let i = 0; i < formatted.length; i += 1) {
      if (formatted[i] >= '0' && formatted[i] <= '9') {
        seenDigits += 1;
        if (seenDigits === digitsBeforeCursor) {
          nextCursor = i + 1;
          break;
        }
      }
    }
  }

  return {
    formatted,
    digits: normalized,
    numericValue: Number(normalized),
    nextCursor,
  };
}

/**
 * مدیریت صحیح کلید Backspace هنگام قرار داشتن کرسر بلافاصله بعد از کاما (مثلاً "2,950|" یا "2,|950"):
 * به‌جای گیر کردن روی کاما، رقم قبل از کاما را حذف می‌کند و مجدداً سه‌رقمی می‌چیند.
 */
export function applyTomanBackspace(value, selStart, selEnd) {
  const str = String(value ?? '');
  if (selStart !== selEnd || selStart <= 1) return null;
  if (str[selStart - 1] !== ',') return null;
  const nextRaw = str.slice(0, selStart - 2) + str.slice(selStart);
  return formatLiveTomanDraft(nextRaw, selStart - 2);
}

/**
 * تشخیص قیمت‌های مشکوک/قدیمی که احتمالاً بر اثر باگ قدیمی نقطه اعشار (مثلاً 2.950 -> 2) ناقص ثبت شده‌اند.
 * بدون تغییر خودکار قیمت، صرفاً برای نمایش هشدار در پنل مدیریت استفاده می‌شود.
 */
export function isSuspiciousLegacyPrice(price) {
  const n = Number(price);
  return Number.isFinite(n) && n > 0 && n < 1000;
}

/**
 * استانداردسازی کد پستی ایران: تبدیل ارقام فارسی/عربی به انگلیسی و حذف فاصله و خط تیره.
 */
export function normalizePostalCode(raw) {
  return toAsciiDigits(String(raw ?? ''))
    .replace(/[\s\u00A0\u200C\-–—_]+/g, '')
    .trim();
}

/**
 * اعتبارسنجی اجباری کد پستی دقیقاً ۱۰ رقمی ایران.
 */
export function validateIranPostalCode(raw) {
  const clean = normalizePostalCode(raw);
  if (!clean) {
    return {
      ok: false,
      value: '',
      error: 'وارد کردن کد پستی ۱۰ رقمی الزامی است.',
    };
  }
  if (/[^\d]/.test(clean)) {
    return {
      ok: false,
      value: clean,
      error: 'کد پستی باید فقط شامل ۱۰ رقم عددی باشد.',
    };
  }
  if (clean.length !== 10) {
    return {
      ok: false,
      value: clean,
      error: `کد پستی ایران باید دقیقاً ۱۰ رقم باشد (اکنون ${clean.length.toLocaleString('fa-IR')} رقم وارد شده است).`,
    };
  }
  return { ok: true, value: clean, error: '' };
}

/**
 * اعتبارسنجی شماره تماس مشتری (حداقل ۱۰ رقم معتبر، منطبق با سرور).
 */
export function validateCheckoutPhone(raw) {
  const digits = toAsciiDigits(String(raw ?? '')).replace(/\D/g, '');
  if (!digits) {
    return { ok: false, value: '', error: 'وارد کردن شماره تماس الزامی است.' };
  }
  if (digits.length < 10 || digits.length > 15) {
    return {
      ok: false,
      value: digits,
      error: 'شماره تماس باید حداقل ۱۰ رقم معتبر باشد (مثلاً 09155834117).',
    };
  }
  return { ok: true, value: digits.slice(-10), error: '' };
}

/**
 * اعتبارسنجی آدرس کامل پستی (حداقل ۵ کاراکتر، منطبق با سرور).
 */
export function validateCheckoutAddress(raw) {
  const clean = String(raw ?? '').trim();
  if (!clean) {
    return { ok: false, value: '', error: 'وارد کردن آدرس کامل پستی الزامی است.' };
  }
  if (clean.length < 5) {
    return {
      ok: false,
      value: clean,
      error: 'لطفاً آدرس کامل و دقیق پستی (استان، شهر، خیابان، پلاک) را وارد کنید.',
    };
  }
  return { ok: true, value: clean, error: '' };
}

