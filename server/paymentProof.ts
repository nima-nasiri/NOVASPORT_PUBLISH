import crypto from 'node:crypto';
import sharp from 'sharp';
import { GoogleGenAI } from '@google/genai';

/**
 * PHASE 1 — PAYMENT PROOF SECURITY ENGINE
 *
 * CRITICAL INVARIANT:
 * A customer-uploaded image is NEVER proof that money was received.
 * No OCR, AI vision model, image detector, or screenshot analysis can
 * independently confirm a bank transfer or set an order to `paid`.
 *
 * Every submitted receipt may ONLY enter `pending_verification`.
 * Only an authenticated, authorized admin who independently verified
 * the actual bank credit in the store's bank account may confirm payment.
 */

export const ALLOWED_RECEIPT_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const ALLOWED_RECEIPT_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
]);

export const MIN_RECEIPT_BYTES = 128;
export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024; // 5 MB
export const MIN_RECEIPT_WIDTH = 120;
export const MIN_RECEIPT_HEIGHT = 120;
export const MAX_RECEIPT_WIDTH = 8000;
export const MAX_RECEIPT_HEIGHT = 8000;
export const MAX_RECEIPT_PIXELS = 32_000_000; // 32 MP decompression-bomb guard

export const PHASH_DUPLICATE_HAMMING = 6; // <= 6/64 bits: likely same/recompressed image
export const PHASH_NEAR_DUPLICATE_HAMMING = 10; // <= 10/64 bits: visually similar warning

export const PENDING_VERIFICATION_STATUS = 'pending_verification' as const;
export const REVIEW_ORDER_STATUS = 'payment_under_review' as const;

export const ALLOWED_MANUAL_VERIFICATION_METHODS = new Set([
  'manual_bank_account_check',
  'bank_statement_reconciliation',
]);

export const FORBIDDEN_PAYMENT_CONFIRM_METHODS = new Set([
  'receipt_image',
  'ocr',
  'ocr_auto',
  'ai',
  'ai_vision',
  'screenshot_only',
  'auto',
]);

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';
export type FlagSeverity = 'info' | 'medium' | 'high' | 'critical';

export interface ProofFlag {
  code: string;
  severity: FlagSeverity;
  messageFa: string;
}

export interface DecodedReceiptInfo {
  ok: true;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  format: 'jpeg' | 'png' | 'webp';
  width: number;
  height: number;
  bytes: number;
  imageSha256: string;
  decodedPixelSha256: string;
  perceptualHash: string;
}

export interface InvalidReceiptInfo {
  ok: false;
  code:
    | 'empty_file'
    | 'file_too_small'
    | 'file_too_large'
    | 'unsupported_mime'
    | 'mime_signature_mismatch'
    | 'unsupported_extension'
    | 'extension_signature_mismatch'
    | 'invalid_magic_bytes'
    | 'decode_failed'
    | 'format_signature_mismatch'
    | 'dimensions_too_small'
    | 'dimensions_too_large'
    | 'too_many_pixels';
  messageFa: string;
}

export type ReceiptValidationResult = DecodedReceiptInfo | InvalidReceiptInfo;

export type ReceiptCategory =
  | 'bank_transfer_receipt'
  | 'card_to_card_receipt'
  | 'pos_receipt'
  | 'unrelated_image'
  | 'unclear'
  | 'unknown';

export interface ExtractedReceiptFields {
  isReceiptLike: boolean;
  receiptCategory: ReceiptCategory;
  detectedSubject?: string;
  amount: number | null;
  currency: 'IRT' | 'IRR' | 'unknown';
  amountText?: string;
  transactionDateIso: string | null;
  transactionDateText?: string;
  destinationCard: string;
  destinationName: string;
  destinationBank: string;
  transactionRef: string;
  suspiciousVisualSignals: string[];
  readability: 'high' | 'medium' | 'low' | 'unreadable';
  /** ALWAYS false: AI/OCR/vision detection can NEVER prove authenticity or bank credit. */
  aiDetectionIsDefinitive: false;
  /** ALWAYS false: extracted fields can NEVER independently confirm payment. */
  isDefinitiveProof: false;
}

export interface OcrAdapterResult {
  ok: boolean;
  status: 'ok' | 'unavailable' | 'failed';
  fields?: ExtractedReceiptFields;
  error?: string;
}

export interface ReceiptOcrAdapter {
  extract(input: {
    buffer: Buffer;
    mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  }): Promise<OcrAdapterResult>;
}

export interface ExistingReceiptRecord {
  receiptId: string;
  orderId: string;
  orderCode?: string;
  imageSha256?: string;
  decodedPixelSha256?: string;
  perceptualHash?: string;
  txRefHash?: string;
  paymentStatus?: string;
}

export interface ReceiptHistoryLookup {
  findBySha256(imageSha256: string, decodedPixelSha256: string): Promise<ExistingReceiptRecord[]>;
  findByTxRefHash(txRefHash: string): Promise<ExistingReceiptRecord[]>;
  listRecentHashes(limit?: number): Promise<ExistingReceiptRecord[]>;
}

export interface OrderPaymentContext {
  orderId: string;
  orderCode: string;
  totalToman: number;
  status: string;
  paymentStatus: string;
  createdAt?: string | null;
  reservationExpiresAt?: string | null;
}

export interface StorePaymentContext {
  cardNumber?: string;
  cardHolder?: string;
  bankName?: string;
}

export interface FieldComparison {
  amountMatches: boolean | null;
  amountNormalizedToman: number | null;
  amountExpectedToman: number;
  currencyAssumedRialToToman: boolean;
  destinationCardMatches: boolean | null;
  destinationHolderMatches: boolean | null;
  destinationBankMatches: boolean | null;
  txRefNormalized: string;
  txRefHash: string;
  dateWithinOrderWindow: boolean | null;
  orderExpired: boolean;
}

export interface PaymentProofEvaluation {
  ok: true;
  /** Hard invariant: receipt submission NEVER produces `paid` or `payment_confirmed`. */
  resultingPaymentStatus: typeof PENDING_VERIFICATION_STATUS;
  resultingOrderStatus: typeof REVIEW_ORDER_STATUS;
  canAutoApprove: false;
  bankCreditVerified: false;
  requiresManualBankVerification: true;
  riskLevel: RiskLevel;
  flags: ProofFlag[];
  ocrStatus: 'ok' | 'unavailable' | 'failed';
  extracted: ExtractedReceiptFields | null;
  comparison: FieldComparison;
  duplicateMatchOrderIds: string[];
  reusedTxRefOrderIds: string[];
  decoded: Omit<DecodedReceiptInfo, 'ok'>;
  disclaimerFa: string;
}

// -----------------------------------------------------------------------------
// Normalization Helpers
// -----------------------------------------------------------------------------
const PERSIAN_DIGIT_MAP: Record<string, string> = {
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
};

export function toAsciiDigits(input: unknown): string {
  return String(input ?? '').replace(/[۰-۹٠-٩]/g, (ch) => PERSIAN_DIGIT_MAP[ch] ?? ch);
}

export function normalizeDigitsOnly(input: unknown): string {
  return toAsciiDigits(input).replace(/\D/g, '');
}

export function normalizeTransactionRef(raw: unknown): string {
  const ascii = toAsciiDigits(raw)
    .toUpperCase()
    .replace(/[\s\-_/:.#]+/g, '')
    .replace(/[^A-Z0-9]/g, '');
  if (ascii.length < 4) return '';
  return ascii.slice(0, 128);
}

export function hashTransactionRef(normalizedRef: string): string {
  const clean = normalizeTransactionRef(normalizedRef);
  if (!clean) return '';
  return crypto
    .createHash('sha256')
    .update(`nova-sport-txref:v1:${clean}`)
    .digest('hex');
}

export function maskCardNumber(raw: unknown): string {
  const d = normalizeDigitsOnly(raw);
  if (d.length >= 16) {
    return `${d.slice(0, 6)}******${d.slice(-4)}`;
  }
  if (d.length >= 4) {
    return `****${d.slice(-4)}`;
  }
  return '';
}

function normalizePersianText(input: unknown): string {
  return toAsciiDigits(input)
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/آ/g, 'ا')
    .replace(/[\u200c\u200d\u200e\u200f\s]+/g, ' ')
    .replace(/بانک/g, '')
    .trim()
    .toLowerCase();
}

export function detectStrictReceiptMagic(
  buf: Buffer
): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function mimeToFormat(mime: 'image/jpeg' | 'image/png' | 'image/webp'): 'jpeg' | 'png' | 'webp' {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'jpeg';
}

function extToMime(fileName: string): string | null {
  const lower = fileName.trim().toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = lower.slice(dot);
  if (!ALLOWED_RECEIPT_EXTENSIONS.has(ext)) return 'unsupported';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

function normalizeDeclaredMime(raw?: string | null): string {
  const m = String(raw || '').split(';')[0].trim().toLowerCase();
  if (m === 'image/jpg') return 'image/jpeg';
  return m;
}

export function hammingDistanceHex(a: string, b: string): number {
  if (!a || !b || a.length !== b.length || !/^[a-f0-9]+$/i.test(a) || !/^[a-f0-9]+$/i.test(b)) {
    return Number.POSITIVE_INFINITY;
  }
  let dist = 0;
  for (let i = 0; i < a.length; i += 2) {
    const x = parseInt(a.slice(i, i + 2), 16) ^ parseInt(b.slice(i, i + 2), 16);
    let v = x;
    while (v !== 0) {
      dist += v & 1;
      v >>= 1;
    }
  }
  return dist;
}

/**
 * Computes a 64-bit difference hash (dHash) from a decoded image using 9x8 grayscale resize.
 * Detects identical, re-compressed, resized, or metadata-stripped duplicate receipt screenshots.
 */
async function computePerceptualHashes(buffer: Buffer): Promise<{
  decodedPixelSha256: string;
  perceptualHash: string;
}> {
  const [norm64, dhash9x8] = await Promise.all([
    sharp(buffer, { limitInputPixels: MAX_RECEIPT_PIXELS, failOn: 'error' })
      .rotate()
      .grayscale()
      .resize(64, 64, { fit: 'fill' })
      .raw()
      .toBuffer(),
    sharp(buffer, { limitInputPixels: MAX_RECEIPT_PIXELS, failOn: 'error' })
      .rotate()
      .grayscale()
      .resize(9, 8, { fit: 'fill' })
      .raw()
      .toBuffer(),
  ]);

  const decodedPixelSha256 = crypto.createHash('sha256').update(norm64).digest('hex');

  let bits = '';
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const left = dhash9x8[row * 9 + col];
      const right = dhash9x8[row * 9 + col + 1];
      bits += left > right ? '1' : '0';
    }
  }
  let hex = '';
  for (let i = 0; i < 64; i += 4) {
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return { decodedPixelSha256, perceptualHash: hex };
}

/**
 * Step 1: Strictly validate uploaded receipt by actual file signature, declared MIME,
 * filename extension, byte size, safe pixel dimensions, and REAL pixel decoding.
 */
export async function validateAndDecodeReceiptImage(params: {
  buffer: Buffer;
  declaredMime?: string | null;
  fileName?: string | null;
}): Promise<ReceiptValidationResult> {
  const { buffer } = params;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return {
      ok: false,
      code: 'empty_file',
      messageFa: 'فایل ارسالی خالی است. لطفاً تصویر واضح رسید واریز (JPG، PNG یا WebP) ارسال کنید.',
    };
  }
  if (buffer.length < MIN_RECEIPT_BYTES) {
    return {
      ok: false,
      code: 'file_too_small',
      messageFa: 'حجم فایل ارسالی بیش از حد کم است و یک تصویر رسید معتبر محسوب نمی‌شود.',
    };
  }
  if (buffer.length > MAX_RECEIPT_BYTES) {
    return {
      ok: false,
      code: 'file_too_large',
      messageFa: 'حجم تصویر بیش از ۵ مگابایت است. لطفاً تصویر کم‌حجم‌تری ارسال کنید.',
    };
  }

  const declared = normalizeDeclaredMime(params.declaredMime);
  if (declared && !ALLOWED_RECEIPT_MIME_TYPES.has(declared)) {
    return {
      ok: false,
      code: 'unsupported_mime',
      messageFa: 'فرمت فایل ارسالی مجاز نیست. فقط تصویر JPG، PNG یا WebP پذیرفته می‌شود.',
    };
  }

  if (params.fileName) {
    const extMime = extToMime(params.fileName);
    if (extMime === 'unsupported') {
      return {
        ok: false,
        code: 'unsupported_extension',
        messageFa: 'پسوند فایل مجاز نیست. فقط فایل‌های تصویری JPG، PNG یا WebP مجاز هستند.',
      };
    }
    const sigPreview = detectStrictReceiptMagic(buffer);
    if (extMime && sigPreview && extMime !== sigPreview) {
      return {
        ok: false,
        code: 'extension_signature_mismatch',
        messageFa: 'پسوند فایل با محتوای واقعی آن مطابقت ندارد و فایل رد شد.',
      };
    }
  }

  const detectedMime = detectStrictReceiptMagic(buffer);
  if (!detectedMime) {
    return {
      ok: false,
      code: 'invalid_magic_bytes',
      messageFa: 'امضای واقعی فایل یک تصویر معتبر JPG، PNG یا WebP نیست.',
    };
  }

  if (declared && declared !== detectedMime) {
    return {
      ok: false,
      code: 'mime_signature_mismatch',
      messageFa: 'نوع اعلام‌شده فایل با امضای واقعی آن مطابقت ندارد و رد شد.',
    };
  }

  // Real pixel decoding (catches truncated, corrupted, spoofed, and bomb files)
  let width = 0;
  let height = 0;
  let decodedFormat = '';
  try {
    const decoded = await sharp(buffer, {
      limitInputPixels: MAX_RECEIPT_PIXELS,
      failOn: 'error',
      sequentialRead: true,
    })
      .toBuffer({ resolveWithObject: true });

    width = decoded.info.width || 0;
    height = decoded.info.height || 0;
    decodedFormat = String(decoded.info.format || '').toLowerCase();
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/pixel limit/i.test(msg)) {
      return {
        ok: false,
        code: 'too_many_pixels',
        messageFa: 'ابعاد پیکسلی تصویر بیش از حد مجاز است و رد شد.',
      };
    }
    return {
      ok: false,
      code: 'decode_failed',
      messageFa: 'فایل تصویر آسیب‌دیده، ناقص یا غیرقابل‌رمزگشایی است. لطفاً اسکرین‌شات یا عکس سالم دیگری ارسال کنید.',
    };
  }

  const expectedFormat = mimeToFormat(detectedMime);
  if (decodedFormat !== expectedFormat) {
    return {
      ok: false,
      code: 'format_signature_mismatch',
      messageFa: 'ساختار واقعی تصویر با فرمت شناسایی‌شده تطابق ندارد.',
    };
  }
  if (width < MIN_RECEIPT_WIDTH || height < MIN_RECEIPT_HEIGHT) {
    return {
      ok: false,
      code: 'dimensions_too_small',
      messageFa: `ابعاد تصویر (${width}×${height}) بیش از حد کوچک است و برای بررسی رسید قابل قبول نیست.`,
    };
  }
  if (width > MAX_RECEIPT_WIDTH || height > MAX_RECEIPT_HEIGHT) {
    return {
      ok: false,
      code: 'dimensions_too_large',
      messageFa: `ابعاد تصویر (${width}×${height}) بیش از حد مجاز است.`,
    };
  }
  if (width * height > MAX_RECEIPT_PIXELS) {
    return {
      ok: false,
      code: 'too_many_pixels',
      messageFa: 'تعداد پیکسل‌های تصویر بیش از حد مجاز است.',
    };
  }

  let decodedPixelSha256 = '';
  let perceptualHash = '';
  try {
    const hashes = await computePerceptualHashes(buffer);
    decodedPixelSha256 = hashes.decodedPixelSha256;
    perceptualHash = hashes.perceptualHash;
  } catch {
    return {
      ok: false,
      code: 'decode_failed',
      messageFa: 'خطا در پردازش پیکسل‌های تصویر رسید. لطفاً تصویر سالم دیگری ارسال کنید.',
    };
  }

  const imageSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return {
    ok: true,
    mimeType: detectedMime,
    format: expectedFormat,
    width,
    height,
    bytes: buffer.length,
    imageSha256,
    decodedPixelSha256,
    perceptualHash,
  };
}

// -----------------------------------------------------------------------------
// Optional Assistive OCR / Vision Extraction via @google/genai (NEVER Proof!)
// -----------------------------------------------------------------------------
const RECEIPT_OCR_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    isReceiptLike: { type: 'boolean' },
    receiptCategory: {
      type: 'string',
      enum: [
        'bank_transfer_receipt',
        'card_to_card_receipt',
        'pos_receipt',
        'unrelated_image',
        'unclear',
        'unknown',
      ],
    },
    detectedSubject: { type: 'string' },
    amount: { type: ['number', 'null'] },
    currency: { type: 'string', enum: ['IRT', 'IRR', 'unknown'] },
    amountText: { type: 'string' },
    transactionDateIso: { type: ['string', 'null'] },
    transactionDateText: { type: 'string' },
    destinationCard: { type: 'string' },
    destinationName: { type: 'string' },
    destinationBank: { type: 'string' },
    transactionRef: { type: 'string' },
    suspiciousVisualSignals: { type: 'array', items: { type: 'string' } },
    readability: { type: 'string', enum: ['high', 'medium', 'low', 'unreadable'] },
  },
  required: [
    'isReceiptLike',
    'receiptCategory',
    'currency',
    'destinationCard',
    'destinationName',
    'destinationBank',
    'transactionRef',
    'suspiciousVisualSignals',
    'readability',
  ],
};

const RECEIPT_OCR_SYSTEM_INSTRUCTION = `You extract visible text fields from Iranian bank transfer / card-to-card receipt images strictly to ASSIST a human store admin.
Rules:
1. Never claim or decide that money was actually received in a bank account.
2. If the image is NOT a payment/bank receipt (e.g. a foot, hand, face, selfie, clothing, meme, landscape, blank screen), set isReceiptLike=false, receiptCategory="unrelated_image", and describe briefly in detectedSubject (in Persian).
3. Extract amount as a plain number using ASCII digits. Set currency="IRR" if labeled ریال/Rial, "IRT" if labeled تومان/Toman, otherwise "unknown".
4. Extract destination card/account number (keep masked digits or last 4 digits), destination holder name, destination bank name, transaction/tracking/RRN reference ID, and date/time (ISO-8601 if clearly parseable, else null).
5. Note any visual anomalies (e.g., inconsistent fonts, misaligned numbers, cropped header/footer, obvious editing artifacts, missing tracking code, UI inconsistencies) in suspiciousVisualSignals (in Persian). Never state that AI-detection is definitive proof.
6. Return valid JSON only matching the schema.`;

export function createGeminiReceiptOcrAdapter(apiKey?: string): ReceiptOcrAdapter {
  const effectiveKey = String(apiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
  return {
    async extract({ buffer, mimeType }) {
      if (!effectiveKey) {
        return { ok: false, status: 'unavailable', error: 'gemini_api_key_missing' };
      }
      try {
        const ai = new GoogleGenAI({
          apiKey: effectiveKey,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        });
        const base64Data = buffer.toString('base64');
        const interaction = await ai.interactions.create({
          model: 'gemini-helium',
          store: false,
          system_instruction: RECEIPT_OCR_SYSTEM_INSTRUCTION,
          input: [
            {
              type: 'text',
              text: 'Extract visible fields from this customer-submitted image and flag whether it looks like a bank receipt or an unrelated/suspicious image. Output JSON only.',
            },
            {
              type: 'image',
              data: base64Data,
              mime_type: mimeType,
            },
          ],
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: RECEIPT_OCR_SCHEMA,
          },
        });
        const text = String(interaction.output_text || '').trim();
        if (!text) {
          return { ok: false, status: 'failed', error: 'empty_ocr_response' };
        }
        const raw = JSON.parse(text) as Record<string, unknown>;
        return {
          ok: true,
          status: 'ok',
          fields: sanitizeExtractedFields(raw),
        };
      } catch (err) {
        return {
          ok: false,
          status: 'failed',
          error: err instanceof Error ? err.message.slice(0, 120) : 'ocr_error',
        };
      }
    },
  };
}

export function sanitizeExtractedFields(raw: Record<string, unknown>): ExtractedReceiptFields {
  const validCategories = new Set<ReceiptCategory>([
    'bank_transfer_receipt',
    'card_to_card_receipt',
    'pos_receipt',
    'unrelated_image',
    'unclear',
    'unknown',
  ]);
  const rawCat = String(raw.receiptCategory || 'unknown') as ReceiptCategory;
  const receiptCategory: ReceiptCategory = validCategories.has(rawCat) ? rawCat : 'unknown';
  const rawReadability = String(raw.readability || 'unreadable');
  const readability =
    rawReadability === 'high' ||
    rawReadability === 'medium' ||
    rawReadability === 'low' ||
    rawReadability === 'unreadable'
      ? rawReadability
      : 'unreadable';

  const rawCurrency = String(raw.currency || 'unknown').toUpperCase();
  const currency: 'IRT' | 'IRR' | 'unknown' =
    rawCurrency === 'IRT' || rawCurrency === 'IRR' ? rawCurrency : 'unknown';

  const rawAmount = raw.amount;
  const parsedAmount =
    typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount > 0
      ? rawAmount
      : typeof rawAmount === 'string'
        ? (() => {
            const cleaned = normalizeDigitsOnly(rawAmount);
            return cleaned ? Number(cleaned) : null;
          })()
        : null;

  const rawDateIso = raw.transactionDateIso ? String(raw.transactionDateIso).trim() : '';
  const dateMs = rawDateIso ? Date.parse(rawDateIso) : NaN;

  const signals = Array.isArray(raw.suspiciousVisualSignals)
    ? raw.suspiciousVisualSignals
        .map((s) => String(s || '').trim().slice(0, 200))
        .filter(Boolean)
        .slice(0, 12)
    : [];

  return {
    isReceiptLike: Boolean(raw.isReceiptLike),
    receiptCategory,
    detectedSubject: String(raw.detectedSubject || '').trim().slice(0, 160),
    amount: parsedAmount && Number.isFinite(parsedAmount) && parsedAmount > 0 ? parsedAmount : null,
    currency,
    amountText: String(raw.amountText || '').trim().slice(0, 80),
    transactionDateIso: Number.isFinite(dateMs) ? new Date(dateMs).toISOString() : null,
    transactionDateText: String(raw.transactionDateText || '').trim().slice(0, 80),
    destinationCard: String(raw.destinationCard || '').trim().slice(0, 48),
    destinationName: String(raw.destinationName || '').trim().slice(0, 120),
    destinationBank: String(raw.destinationBank || '').trim().slice(0, 80),
    transactionRef: normalizeTransactionRef(raw.transactionRef),
    suspiciousVisualSignals: signals,
    readability,
    // HARD INVARIANTS — NEVER true under any circumstance
    aiDetectionIsDefinitive: false,
    isDefinitiveProof: false,
  };
}

// -----------------------------------------------------------------------------
// Field Comparison Helpers
// -----------------------------------------------------------------------------
export function isOrderExpiredAt(
  order: Pick<OrderPaymentContext, 'status' | 'reservationExpiresAt'>,
  nowMs: number = Date.now()
): boolean {
  const st = String(order.status || '').trim().toLowerCase();
  if (st === 'expired') return true;
  if (!order.reservationExpiresAt) return false;
  const expMs = Date.parse(String(order.reservationExpiresAt));
  if (!Number.isFinite(expMs)) return false;
  return expMs < nowMs;
}

function compareAmount(
  extracted: ExtractedReceiptFields | null,
  expectedToman: number
): {
  matches: boolean | null;
  normalizedToman: number | null;
  assumedRialToToman: boolean;
} {
  if (!extracted || extracted.amount == null || !Number.isFinite(extracted.amount)) {
    return { matches: null, normalizedToman: null, assumedRialToToman: false };
  }
  if (!Number.isFinite(expectedToman) || expectedToman <= 0) {
    return { matches: null, normalizedToman: extracted.amount, assumedRialToToman: false };
  }

  const raw = extracted.amount;
  if (extracted.currency === 'IRR') {
    const asToman = raw / 10;
    return {
      matches: Math.abs(asToman - expectedToman) < 1,
      normalizedToman: Math.round(asToman),
      assumedRialToToman: false,
    };
  }
  if (extracted.currency === 'IRT') {
    return {
      matches: Math.abs(raw - expectedToman) < 1,
      normalizedToman: Math.round(raw),
      assumedRialToToman: false,
    };
  }

  // Currency ambiguous: test exact Toman match, then 10x Rial match (flag ambiguity!)
  if (Math.abs(raw - expectedToman) < 1) {
    return { matches: true, normalizedToman: Math.round(raw), assumedRialToToman: false };
  }
  if (Math.abs(raw / 10 - expectedToman) < 1) {
    return { matches: true, normalizedToman: Math.round(raw / 10), assumedRialToToman: true };
  }
  return { matches: false, normalizedToman: Math.round(raw), assumedRialToToman: false };
}

function compareDestinationCard(
  extractedCard: string,
  configuredCard: string
): boolean | null {
  const extDigits = normalizeDigitsOnly(extractedCard);
  const cfgDigits = normalizeDigitsOnly(configuredCard);
  if (!extDigits || !cfgDigits || cfgDigits.length < 4) return null;

  if (extDigits.length >= 16 && cfgDigits.length >= 16) {
    return extDigits.slice(0, 16) === cfgDigits.slice(0, 16);
  }
  // Masked card comparison (last 4 + optional first 6 if present)
  const extLast4 = extDigits.slice(-4);
  const cfgLast4 = cfgDigits.slice(-4);
  if (extDigits.length >= 4 && extLast4 !== cfgLast4) {
    return false;
  }
  if (extDigits.length >= 10 && cfgDigits.length >= 6) {
    const extFirst6 = extDigits.slice(0, 6);
    const cfgFirst6 = cfgDigits.slice(0, 6);
    if (extFirst6 !== cfgFirst6) return false;
  }
  return extLast4 === cfgLast4;
}

function compareDestinationText(extractedText: string, configuredText: string): boolean | null {
  const a = normalizePersianText(extractedText);
  const b = normalizePersianText(configuredText);
  if (!a || !b) return null;
  if (a === b || a.includes(b) || b.includes(a)) return true;

  // Token overlap fallback for middle names or bank abbreviations
  const aTokens = a.split(' ').filter((t) => t.length >= 2);
  const bTokens = b.split(' ').filter((t) => t.length >= 2);
  if (!aTokens.length || !bTokens.length) return null;
  const overlap = aTokens.filter((t) => bTokens.includes(t)).length;
  return overlap >= Math.min(2, bTokens.length);
}

function computeRiskLevel(flags: ProofFlag[]): RiskLevel {
  if (flags.some((f) => f.severity === 'critical')) return 'critical';
  if (flags.some((f) => f.severity === 'high')) return 'high';
  if (flags.some((f) => f.severity === 'medium')) return 'medium';
  return 'low';
}

// -----------------------------------------------------------------------------
// Main Evaluation Pipeline (NEVER Sets `paid`!)
// -----------------------------------------------------------------------------
export async function evaluatePaymentProof(params: {
  decoded: DecodedReceiptInfo;
  buffer: Buffer;
  order: OrderPaymentContext;
  storePayment: StorePaymentContext;
  historyLookup: ReceiptHistoryLookup;
  ocrAdapter?: ReceiptOcrAdapter;
  nowMs?: number;
}): Promise<PaymentProofEvaluation> {
  const nowMs = params.nowMs ?? Date.now();
  const { decoded, buffer, order, storePayment, historyLookup } = params;
  const flags: ProofFlag[] = [];
  const duplicateMatchOrderIds = new Set<string>();
  const reusedTxRefOrderIds = new Set<string>();

  // 1) Order expiration check
  const orderExpired = isOrderExpiredAt(order, nowMs);
  if (orderExpired) {
    flags.push({
      code: 'ORDER_EXPIRED',
      severity: 'critical',
      messageFa: 'مهلت رزرو/پرداخت این سفارش منقضی شده است. نباید بدون بررسی مجدد موجودی و حساب بانکی تأیید شود.',
    });
  }

  // 2) Exact byte & decoded-pixel duplicate image check
  const exactMatches = await historyLookup.findBySha256(
    decoded.imageSha256,
    decoded.decodedPixelSha256
  );
  for (const m of exactMatches) {
    if (m.orderId && m.orderId !== order.orderId) {
      duplicateMatchOrderIds.add(m.orderId);
    } else if (m.orderId === order.orderId) {
      duplicateMatchOrderIds.add(`${m.orderId}:same_order`);
    }
  }
  if (exactMatches.length > 0) {
    const otherOrders = Array.from(duplicateMatchOrderIds)
      .filter((id) => !id.endsWith(':same_order'));
    flags.push({
      code: 'DUPLICATE_IMAGE_EXACT',
      severity: 'critical',
      messageFa:
        otherOrders.length > 0
          ? `تصویر رسید دقیقاً تکراری است و قبلاً روی سفارش دیگری (${otherOrders.join(', ')}) ثبت شده است.`
          : 'این تصویر رسید دقیقاً مشابه رسید قبلی همین سفارش است.',
    });
  }

  // 3) Perceptual hash (dHash) duplicate / re-compressed screenshot check
  const recentHashes = await historyLookup.listRecentHashes(200);
  let bestPerceptualDist = Number.POSITIVE_INFINITY;
  let perceptualMatchOrder = '';
  for (const h of recentHashes) {
    if (!h.perceptualHash) continue;
    if (h.imageSha256 === decoded.imageSha256) continue; // already caught as exact
    const dist = hammingDistanceHex(decoded.perceptualHash, h.perceptualHash);
    if (dist < bestPerceptualDist) {
      bestPerceptualDist = dist;
      perceptualMatchOrder = h.orderId || '';
    }
    if (dist <= PHASH_DUPLICATE_HAMMING && h.orderId && h.orderId !== order.orderId) {
      duplicateMatchOrderIds.add(h.orderId);
    }
  }
  if (bestPerceptualDist <= PHASH_DUPLICATE_HAMMING) {
    flags.push({
      code: 'DUPLICATE_IMAGE_PERCEPTUAL',
      severity: 'high',
      messageFa:
        perceptualMatchOrder && perceptualMatchOrder !== order.orderId
          ? `تصویر رسید از نظر بصری تقریباً یکسان با رسید سفارش دیگری (${perceptualMatchOrder}) است (احتمال تغییر حجم یا فشرده‌سازی مجدد).`
          : 'تصویر رسید از نظر بصری تقریباً یکسان با یک تصویر ثبت‌شده قبلی است.',
    });
  } else if (bestPerceptualDist <= PHASH_NEAR_DUPLICATE_HAMMING) {
    flags.push({
      code: 'NEAR_DUPLICATE_IMAGE',
      severity: 'medium',
      messageFa: 'شباهت بصری قابل توجه با یکی از تصاویر رسید قبلی مشاهده شد؛ با دقت بررسی کنید.',
    });
  }

  // 4) Optional assistive OCR / vision field extraction
  let ocrStatus: 'ok' | 'unavailable' | 'failed' = 'unavailable';
  let extracted: ExtractedReceiptFields | null = null;
  if (params.ocrAdapter) {
    const ocrRes = await params.ocrAdapter.extract({
      buffer,
      mimeType: decoded.mimeType,
    });
    ocrStatus = ocrRes.status;
    if (ocrRes.ok && ocrRes.fields) {
      extracted = ocrRes.fields;
    } else if (ocrRes.status === 'unavailable') {
      flags.push({
        code: 'OCR_UNAVAILABLE',
        severity: 'info',
        messageFa: 'استخراج خودکار متن رسید در دسترس نیست؛ بررسی کامل دستی و تطبیق با حساب بانکی الزامی است.',
      });
    } else {
      flags.push({
        code: 'OCR_FAILED',
        severity: 'info',
        messageFa: 'خواندن خودکار فیلدهای رسید ناموفق بود؛ بررسی کامل دستی الزامی است.',
      });
    }
  } else {
    flags.push({
      code: 'OCR_UNAVAILABLE',
      severity: 'info',
      messageFa: 'سرویس استخراج متن رسید فعال نیست؛ بررسی دستی و تطبیق با حساب بانکی الزامی است.',
    });
  }

  // 5) Check extracted fields & suspicious visual flags
  let txRefNormalized = '';
  let txRefHash = '';
  let amountCmp = { matches: null as boolean | null, normalizedToman: null as number | null, assumedRialToToman: false };
  let destCardMatches: boolean | null = null;
  let destHolderMatches: boolean | null = null;
  let destBankMatches: boolean | null = null;
  let dateWithinOrderWindow: boolean | null = null;

  if (extracted) {
    if (!extracted.isReceiptLike || extracted.receiptCategory === 'unrelated_image') {
      flags.push({
        code: 'UNRELATED_IMAGE',
        severity: 'high',
        messageFa: `تصویر ارسالی شبیه رسید بانکی به نظر نمی‌رسد${extracted.detectedSubject ? ` (محتوای تشخیص‌داده‌شده: ${extracted.detectedSubject})` : ''}.`,
      });
    } else if (extracted.readability === 'low' || extracted.readability === 'unreadable' || extracted.receiptCategory === 'unclear') {
      flags.push({
        code: 'LOW_READABILITY',
        severity: 'medium',
        messageFa: 'کیفیت یا خوانایی تصویر رسید پایین است؛ برای بررسی دقیق‌تر، تصویر واضح‌تری لازم است.',
      });
    }

    if (extracted.suspiciousVisualSignals.length > 0) {
      flags.push({
        code: 'SUSPICIOUS_VISUAL_INCONSISTENCY',
        severity: 'high',
        messageFa: `نشانه‌های مشکوک بصری (صرفاً هشدار کمکی و غیرقطعی): ${extracted.suspiciousVisualSignals.slice(0, 3).join(' | ')}`,
      });
    }

    if (extracted.isReceiptLike) {
      // Amount check
      amountCmp = compareAmount(extracted, order.totalToman);
      if (amountCmp.matches === false) {
        flags.push({
          code: 'AMOUNT_MISMATCH',
          severity: 'critical',
          messageFa: `مبلغ استخراج‌شده (${amountCmp.normalizedToman?.toLocaleString('en-US') ?? '—'}) با مبلغ سفارش (${order.totalToman.toLocaleString('en-US')} تومان) مطابقت ندارد.`,
        });
      } else if (amountCmp.matches === null) {
        flags.push({
          code: 'AMOUNT_MISSING',
          severity: 'medium',
          messageFa: 'مبلغ تراکنش از تصویر رسید خوانده نشد.',
        });
      } else if (amountCmp.assumedRialToToman) {
        flags.push({
          code: 'CURRENCY_AMBIGUOUS',
          severity: 'medium',
          messageFa: 'واحد پول (ریال/تومان) در رسید نامشخص است؛ مبلغ با فرض تبدیل ریال به تومان مطابقت داشت.',
        });
      }

      // Destination checks
      destCardMatches = compareDestinationCard(extracted.destinationCard, storePayment.cardNumber || '');
      destHolderMatches = compareDestinationText(extracted.destinationName, storePayment.cardHolder || '');
      destBankMatches = compareDestinationText(extracted.destinationBank, storePayment.bankName || '');

      if (destCardMatches === false || destHolderMatches === false) {
        const parts: string[] = [];
        if (destCardMatches === false) parts.push('شماره کارت مقصد');
        if (destHolderMatches === false) parts.push('نام دارنده حساب مقصد');
        flags.push({
          code: 'DESTINATION_MISMATCH',
          severity: 'critical',
          messageFa: `${parts.join(' و ')} در رسید با اطلاعات بانکی فروشگاه مطابقت ندارد.`,
        });
      } else if (destCardMatches === null && destHolderMatches === null) {
        flags.push({
          code: 'DESTINATION_MISSING',
          severity: 'medium',
          messageFa: 'اطلاعات کارت/حساب مقصد از تصویر رسید استخراج نشد.',
        });
      }

      if (destBankMatches === false) {
        flags.push({
          code: 'DESTINATION_BANK_MISMATCH',
          severity: 'high',
          messageFa: 'نام بانک مقصد با بانک ثبت‌شده فروشگاه مطابقت ندارد.',
        });
      }

      // Transaction reference & reuse check
      txRefNormalized = normalizeTransactionRef(extracted.transactionRef);
      txRefHash = txRefNormalized ? hashTransactionRef(txRefNormalized) : '';
      if (!txRefNormalized) {
        flags.push({
          code: 'TRANSACTION_REF_MISSING',
          severity: 'medium',
          messageFa: 'شماره پیگیری / ارجاع تراکنش از تصویر رسید استخراج نشد.',
        });
      } else {
        const txMatches = await historyLookup.findByTxRefHash(txRefHash);
        for (const tm of txMatches) {
          if (tm.orderId && tm.orderId !== order.orderId) {
            reusedTxRefOrderIds.add(tm.orderId);
          }
        }
        if (reusedTxRefOrderIds.size > 0) {
          flags.push({
            code: 'REUSED_TRANSACTION_REF',
            severity: 'critical',
            messageFa: `شماره پیگیری این تراکنش قبلاً برای سفارش دیگری (${Array.from(reusedTxRefOrderIds).join(', ')}) استفاده شده است.`,
          });
        }
      }

      // Transaction timestamp check
      if (extracted.transactionDateIso) {
        const txMs = Date.parse(extracted.transactionDateIso);
        const createdMs = order.createdAt ? Date.parse(String(order.createdAt)) : NaN;
        if (Number.isFinite(txMs)) {
          if (txMs > nowMs + 15 * 60 * 1000) {
            dateWithinOrderWindow = false;
            flags.push({
              code: 'DATE_IN_FUTURE',
              severity: 'high',
              messageFa: 'تاریخ/زمان درج‌شده روی رسید جلوتر از زمان فعلی است.',
            });
          } else if (Number.isFinite(createdMs) && txMs < createdMs - 10 * 60 * 1000) {
            dateWithinOrderWindow = false;
            flags.push({
              code: 'DATE_BEFORE_ORDER',
              severity: 'high',
              messageFa: 'تاریخ/زمان درج‌شده روی رسید مربوط به قبل از ثبت این سفارش است.',
            });
          } else {
            dateWithinOrderWindow = true;
          }
        }
      }
    }
  }

  // 6) Mandatory policy flag — ALWAYS present while bank credit is unverified
  flags.push({
    code: 'BANK_CREDIT_NOT_VERIFIED',
    severity: 'info',
    messageFa: 'تصویر رسید هرگز اثبات قطعی دریافت وجه نیست. تأیید نهایی فقط پس از مشاهده واریز واقعی در حساب بانکی فروشگاه توسط مدیر مجاز است.',
  });

  const riskLevel = computeRiskLevel(flags);
  const { ok: _discardOk, ...decodedMeta } = decoded;
  void _discardOk;

  return {
    ok: true,
    resultingPaymentStatus: PENDING_VERIFICATION_STATUS,
    resultingOrderStatus: REVIEW_ORDER_STATUS,
    canAutoApprove: false,
    bankCreditVerified: false,
    requiresManualBankVerification: true,
    riskLevel,
    flags,
    ocrStatus,
    extracted,
    comparison: {
      amountMatches: amountCmp.matches,
      amountNormalizedToman: amountCmp.normalizedToman,
      amountExpectedToman: order.totalToman,
      currencyAssumedRialToToman: amountCmp.assumedRialToToman,
      destinationCardMatches: destCardMatches,
      destinationHolderMatches: destHolderMatches,
      destinationBankMatches: destBankMatches,
      txRefNormalized,
      txRefHash,
      dateWithinOrderWindow,
      orderExpired,
    },
    duplicateMatchOrderIds: Array.from(duplicateMatchOrderIds),
    reusedTxRefOrderIds: Array.from(reusedTxRefOrderIds),
    decoded: decodedMeta,
    disclaimerFa:
      'تحلیل تصویر و OCR صرفاً ابزار کمکی برای بررسی اولیه است و هیچ‌گاه واریز بانکی یا اصالت تصویر را به‌صورت قطعی تأیید نمی‌کند.',
  };
}

// -----------------------------------------------------------------------------
// Admin Manual Bank-Credit Confirmation Gate (Shared Server Policy)
// -----------------------------------------------------------------------------
export interface AdminPaymentConfirmationCheckInput {
  orderId: string;
  orderStatus: string;
  currentPaymentStatus: string;
  adminUid: string;
  bankCreditVerified: unknown;
  verificationMethod: unknown;
  paymentRef: unknown;
  existingTxRefClaimOrderId?: string | null;
}

export interface AdminPaymentConfirmationCheckResult {
  ok: boolean;
  code?: string;
  messageFa?: string;
  normalizedRef?: string;
  txRefHash?: string;
  verificationMethod?: string;
}

export function validateAdminPaymentConfirmation(
  input: AdminPaymentConfirmationCheckInput
): AdminPaymentConfirmationCheckResult {
  const curPay = String(input.currentPaymentStatus || 'unpaid').trim();
  const curStatus = String(input.orderStatus || '').trim().toLowerCase();

  if (curPay === 'paid') {
    return {
      ok: false,
      code: 'already_paid',
      messageFa: 'پرداخت این سفارش قبلاً تأیید شده است (جلوگیری از تأیید تکراری).',
    };
  }
  if (curPay === 'refunded') {
    return {
      ok: false,
      code: 'order_refunded',
      messageFa: 'این سفارش بازپرداخت شده است.',
    };
  }
  if (curStatus === 'rejected' || curStatus === 'cancelled' || curStatus === 'canceled' || curStatus === 'expired') {
    return {
      ok: false,
      code: 'order_closed',
      messageFa: 'سفارش رد، لغو یا منقضی‌شده قابل تأیید پرداخت نیست.',
    };
  }
  if (curStatus === 'awaiting_admin_confirmation' || curStatus === 'new') {
    return {
      ok: false,
      code: 'order_approval_required',
      messageFa: 'ابتدا باید موجودی سفارش تأیید شود.',
    };
  }
  if (!input.adminUid || !/^[a-zA-Z0-9_\-]{1,128}$/.test(String(input.adminUid))) {
    return {
      ok: false,
      code: 'missing_admin_uid',
      messageFa: 'هویت احرازشده مدیر (UID) برای ثبت تأیید پرداخت الزامی است.',
    };
  }
  const method = String(input.verificationMethod || '').trim();
  if (FORBIDDEN_PAYMENT_CONFIRM_METHODS.has(method.toLowerCase())) {
    return {
      ok: false,
      code: 'forbidden_verification_method',
      messageFa: 'تأیید پرداخت بر اساس تصویر رسید، OCR یا هوش مصنوعی مجاز نیست. باید واریز واقعی در حساب بانکی تأیید شود.',
    };
  }
  if (!ALLOWED_MANUAL_VERIFICATION_METHODS.has(method)) {
    return {
      ok: false,
      code: 'invalid_verification_method',
      messageFa: 'روش تأیید پرداخت معتبر نیست. لطفاً تأیید دستی حساب بانکی را انتخاب کنید.',
    };
  }
  if (input.bankCreditVerified !== true) {
    return {
      ok: false,
      code: 'bank_credit_not_verified',
      messageFa: 'تأیید پرداخت بدون تیک صریح «مشاهده واریز واقعی در حساب بانکی فروشگاه» مجاز نیست.',
    };
  }
  const normalizedRef = normalizeTransactionRef(input.paymentRef);
  if (!normalizedRef || normalizedRef.length < 4) {
    return {
      ok: false,
      code: 'payment_ref_required',
      messageFa: 'برای تأیید پرداخت، وارد کردن شماره پیگیری / مرجع بانکی معتبر (حداقل ۴ کاراکتر) الزامی است.',
    };
  }
  const txRefHash = hashTransactionRef(normalizedRef);
  if (input.existingTxRefClaimOrderId && input.existingTxRefClaimOrderId !== input.orderId) {
    return {
      ok: false,
      code: 'duplicate_payment_ref',
      messageFa: `این شماره پیگیری بانکی قبلاً برای تأیید سفارش دیگری (${input.existingTxRefClaimOrderId}) ثبت شده است.`,
    };
  }

  return {
    ok: true,
    normalizedRef,
    txRefHash,
    verificationMethod: method,
  };
}
