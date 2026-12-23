import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { build as esbuild } from 'esbuild';
import {
  validateAndDecodeReceiptImage,
  evaluatePaymentProof,
  validateAdminPaymentConfirmation,
  normalizeTransactionRef,
  hashTransactionRef,
  PENDING_VERIFICATION_STATUS,
  REVIEW_ORDER_STATUS,
  type ExistingReceiptRecord,
  type ReceiptHistoryLookup,
  type ReceiptOcrAdapter,
  type ExtractedReceiptFields,
} from '../server/paymentProof.ts';
import { isOrderReservationExpired } from '../server/orderState.ts';

// ---------------------------------------------------------------------------
// Synthetic helpers (ZERO production Firestore, ZERO real customer data)
// ---------------------------------------------------------------------------
const NOW_ISO = '2026-12-20T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

const BASE_ORDER = {
  orderId: 'ord_test_synthetic_001',
  orderCode: 'NV-261220-0001',
  totalToman: 1_500_000,
  status: 'awaiting_payment',
  paymentStatus: 'unpaid',
  createdAt: '2026-12-20T11:30:00.000Z',
  reservationExpiresAt: '2026-12-20T13:30:00.000Z',
};

const STORE_PAYMENT = {
  cardNumber: '6037997123456789',
  cardHolder: 'نوا اسپرت',
  bankName: 'بانک ملی',
};

async function makeGradientReceiptBuffer(
  format: 'png' | 'jpeg' | 'webp' = 'png',
  width = 480,
  height = 640,
  seed = 1
): Promise<Buffer> {
  // Structured high-contrast gradient + horizontal blocks so dHash is non-trivial & stable under recompression
  const channels = 3;
  const raw = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const band = ((Math.floor(y / 64) + seed) % 2 === 0 ? 1 : -1) * 60;
      const col = Math.floor((x / width) * 180);
      const r = Math.max(0, Math.min(255, col + band + ((seed * 37) % 50)));
      const g = Math.max(0, Math.min(255, 120 + Math.floor((y / height) * 100) - Math.floor(band / 2)));
      const b = Math.max(0, Math.min(255, 220 - col + ((seed * 19) % 40)));
      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
    }
  }
  const img = sharp(raw, { raw: { width, height, channels } });
  if (format === 'jpeg') return img.jpeg({ quality: 88 }).toBuffer();
  if (format === 'webp') return img.webp({ quality: 85 }).toBuffer();
  return img.png().toBuffer();
}

function makeHistoryLookup(records: ExistingReceiptRecord[] = []): ReceiptHistoryLookup {
  return {
    async findBySha256(imageSha256, decodedPixelSha256) {
      return records.filter(
        (r) =>
          (r.imageSha256 && r.imageSha256 === imageSha256) ||
          (r.decodedPixelSha256 && r.decodedPixelSha256 === decodedPixelSha256)
      );
    },
    async findByTxRefHash(txRefHash) {
      return records.filter((r) => r.txRefHash && r.txRefHash === txRefHash);
    },
    async listRecentHashes() {
      return records;
    },
  };
}

function makeMockOcr(overrides: Partial<ExtractedReceiptFields> = {}): ReceiptOcrAdapter {
  const base: ExtractedReceiptFields = {
    isReceiptLike: true,
    receiptCategory: 'bank_receipt',
    detectedSubject: 'کارت به کارت',
    amount: 1_500_000,
    currency: 'IRT',
    amountText: '1,500,000 تومان',
    transactionDateIso: '2026-12-20T11:45:00.000Z',
    transactionDateText: '2026-12-20 11:45',
    destinationCard: '6037-99**-****-6789',
    destinationName: 'نوا اسپرت',
    destinationBank: 'بانک ملی',
    transactionRef: '987654321012',
    suspiciousVisualSignals: [],
    readability: 'high',
    aiDetectionIsDefinitive: false,
    isDefinitiveProof: false,
  };
  return {
    async extract() {
      return {
        ok: true,
        status: 'ok',
        fields: { ...base, ...overrides, aiDetectionIsDefinitive: false, isDefinitiveProof: false },
      };
    },
  };
}

function assertNeverAutoPaid(evalRes: Awaited<ReturnType<typeof evaluatePaymentProof>>) {
  assert.equal(evalRes.resultingPaymentStatus, PENDING_VERIFICATION_STATUS);
  assert.notEqual(evalRes.resultingPaymentStatus, 'paid');
  assert.equal(evalRes.resultingOrderStatus, REVIEW_ORDER_STATUS);
  assert.equal(evalRes.canAutoApprove, false);
  assert.equal(evalRes.bankCreditVerified, false);
  assert.equal(evalRes.requiresManualBankVerification, true);
  assert.ok(
    evalRes.flags.some((f) => f.code === 'BANK_CREDIT_NOT_VERIFIED'),
    'must always include BANK_CREDIT_NOT_VERIFIED flag'
  );
}

// ---------------------------------------------------------------------------
// 1. File validation, magic bytes, decoding & anti-spoofing
// ---------------------------------------------------------------------------
test('accepts valid PNG, JPEG, and WebP images with exact/pixel SHA-256 and 16-hex dHash', async () => {
  for (const [format, mime, ext] of [
    ['png', 'image/png', 'receipt.png'],
    ['jpeg', 'image/jpeg', 'receipt.jpg'],
    ['webp', 'image/webp', 'receipt.webp'],
  ] as const) {
    const buf = await makeGradientReceiptBuffer(format, 400, 500, 2);
    const res = await validateAndDecodeReceiptImage({
      buffer: buf,
      declaredMime: mime,
      fileName: ext,
    });
    assert.equal(res.ok, true, `${format} should decode cleanly`);
    if (res.ok) {
      assert.equal(res.mimeType, mime);
      assert.equal(res.format, format);
      assert.equal(res.width, 400);
      assert.equal(res.height, 500);
      assert.match(res.imageSha256, /^[a-f0-9]{64}$/);
      assert.match(res.decodedPixelSha256, /^[a-f0-9]{64}$/);
      assert.match(res.perceptualHash, /^[a-f0-9]{16}$/);
    }
  }
});

test('rejects spoofed HTML/PDF disguised as JPG, corrupted/truncated image, tiny image, and unsupported MIME/ext', async () => {
  // Spoofed HTML with .jpg extension
  const fakeHtml = Buffer.from('<html><body><script>alert(1)</script>'.repeat(10) + '</body></html>');
  const htmlRes = await validateAndDecodeReceiptImage({
    buffer: fakeHtml,
    declaredMime: 'image/jpeg',
    fileName: 'receipt.jpg',
  });
  assert.equal(htmlRes.ok, false);

  // Spoofed PDF magic bytes
  const fakePdf = Buffer.from('%PDF-1.7\n' + '0'.repeat(512));
  const pdfRes = await validateAndDecodeReceiptImage({
    buffer: fakePdf,
    declaredMime: 'application/pdf',
    fileName: 'receipt.pdf',
  });
  assert.equal(pdfRes.ok, false);

  // Truncated/corrupted JPEG header
  const validJpg = await makeGradientReceiptBuffer('jpeg', 320, 320, 3);
  const corruptJpg = validJpg.subarray(0, 220);
  const corruptRes = await validateAndDecodeReceiptImage({
    buffer: corruptJpg,
    declaredMime: 'image/jpeg',
    fileName: 'corrupt.jpg',
  });
  assert.equal(corruptRes.ok, false);

  // Extension/MIME mismatch (real PNG bytes declared as .jpg)
  const validPng = await makeGradientReceiptBuffer('png', 320, 320, 4);
  const mismatchRes = await validateAndDecodeReceiptImage({
    buffer: validPng,
    declaredMime: 'image/jpeg',
    fileName: 'spoof.jpg',
  });
  assert.equal(mismatchRes.ok, false);

  // Too small dimensions (<120px)
  const tinyPng = await makeGradientReceiptBuffer('png', 64, 64, 5);
  const tinyRes = await validateAndDecodeReceiptImage({
    buffer: tinyPng,
    declaredMime: 'image/png',
    fileName: 'tiny.png',
  });
  assert.equal(tinyRes.ok, false);

  // Too small byte size (<128 bytes)
  const smallBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const smallRes = await validateAndDecodeReceiptImage({
    buffer: smallBuf,
    declaredMime: 'image/png',
    fileName: 'empty.png',
  });
  assert.equal(smallRes.ok, false);
});

// ---------------------------------------------------------------------------
// 2. Required Fraud & Edge-Case Scenarios
// ---------------------------------------------------------------------------
test('scenario: unrelated image (photo of a foot) is flagged and NEVER marks order paid', async () => {
  const buf = await makeGradientReceiptBuffer('jpeg', 480, 640, 10);
  const decoded = await validateAndDecodeReceiptImage({ buffer: buf, declaredMime: 'image/jpeg', fileName: 'foot.jpg' });
  assert.equal(decoded.ok, true);
  if (!decoded.ok) return;

  const evalRes = await evaluatePaymentProof({
    decoded,
    buffer: buf,
    order: BASE_ORDER,
    storePayment: STORE_PAYMENT,
    historyLookup: makeHistoryLookup(),
    ocrAdapter: makeMockOcr({
      isReceiptLike: false,
      receiptCategory: 'unrelated_photo',
      detectedSubject: 'عکس پا / بدن انسان',
      amount: null,
      currency: 'unknown',
      destinationCard: '',
      destinationName: '',
      destinationBank: '',
      transactionRef: '',
    }),
    nowMs: NOW_MS,
  });

  assertNeverAutoPaid(evalRes);
  assert.ok(evalRes.flags.some((f) => f.code === 'UNRELATED_IMAGE'));
  assert.ok(evalRes.riskLevel === 'high' || evalRes.riskLevel === 'critical');
});

test('scenario: AI-generated fake receipt is flagged as non-definitive and NEVER marks order paid', async () => {
  const buf = await makeGradientReceiptBuffer('png', 480, 640, 11);
  const decoded = await validateAndDecodeReceiptImage({ buffer: buf, declaredMime: 'image/png', fileName: 'ai_fake.png' });
  assert.equal(decoded.ok, true);
  if (!decoded.ok) return;

  const evalRes = await evaluatePaymentProof({
    decoded,
    buffer: buf,
    order: BASE_ORDER,
    storePayment: STORE_PAYMENT,
    historyLookup: makeHistoryLookup(),
    ocrAdapter: makeMockOcr({
      suspiciousVisualSignals: ['فونت غیرعادی و بافت شبیه تصویر تولیدشده با هوش مصنوعی'],
    }),
    nowMs: NOW_MS,
  });

  assertNeverAutoPaid(evalRes);
  assert.equal(evalRes.extracted?.aiDetectionIsDefinitive, false);
  assert.equal(evalRes.extracted?.isDefinitiveProof, false);
  assert.ok(evalRes.flags.some((f) => f.code === 'SUSPICIOUS_VISUAL_INCONSISTENCY'));
});

test('scenario: edited screenshot is flagged as suspicious and stays pending_verification', async () => {
  const buf = await makeGradientReceiptBuffer('png', 480, 640, 12);
  const decoded = await validateAndDecodeReceiptImage({ buffer: buf, declaredMime: 'image/png', fileName: 'edited.png' });
  assert.equal(decoded.ok, true);
  if (!decoded.ok) return;

  const evalRes = await evaluatePaymentProof({
    decoded,
    buffer: buf,
    order: BASE_ORDER,
    storePayment: STORE_PAYMENT,
    historyLookup: makeHistoryLookup(),
    ocrAdapter: makeMockOcr({
      suspiciousVisualSignals: ['ناهمگونی پس‌زمینه پشت عدد مبلغ و تاریخ (احتمال ویرایش)'],
    }),
    nowMs: NOW_MS,
  });

  assertNeverAutoPaid(evalRes);
  assert.ok(evalRes.flags.some((f) => f.code === 'SUSPICIOUS_VISUAL_INCONSISTENCY'));
});

test('scenario: exact duplicate receipt and recompressed/resized perceptual duplicate are both detected', async () => {
  const origBuf = await makeGradientReceiptBuffer('png', 520, 680, 21);
  const origDecoded = await validateAndDecodeReceiptImage({ buffer: origBuf, declaredMime: 'image/png', fileName: 'orig.png' });
  assert.equal(origDecoded.ok, true);
  if (!origDecoded.ok) return;

  const history = makeHistoryLookup([
    {
      receiptId: 'rcpt_prev_001',
      orderId: 'ord_prev_001',
      orderCode: 'NV-261219-9999',
      imageSha256: origDecoded.imageSha256,
      decodedPixelSha256: origDecoded.decodedPixelSha256,
      perceptualHash: origDecoded.perceptualHash,
    },
  ]);

  // Exact duplicate
  const exactEval = await evaluatePaymentProof({
    decoded: origDecoded,
    buffer: origBuf,
    order: BASE_ORDER,
    storePayment: STORE_PAYMENT,
    historyLookup: history,
    ocrAdapter: makeMockOcr({ transactionRef: '111122223333' }),
    nowMs: NOW_MS,
  });
  assertNeverAutoPaid(exactEval);
  assert.equal(exactEval.riskLevel, 'critical');
  assert.ok(exactEval.flags.some((f) => f.code === 'DUPLICATE_IMAGE_EXACT'));
  assert.ok(exactEval.duplicateMatchOrderIds.includes('ord_prev_001'));

  // Recompressed & resized duplicate (different byte SHA-256, matching dHash)
  const recompressedBuf = await sharp(origBuf).resize(390, 510).jpeg({ quality: 55 }).toBuffer();
  const recompDecoded = await validateAndDecodeReceiptImage({
    buffer: recompressedBuf,
    declaredMime: 'image/jpeg',
    fileName: 'recomp.jpg',
  });
  assert.equal(recompDecoded.ok, true);
  if (!recompDecoded.ok) return;
  assert.notEqual(recompDecoded.imageSha256, origDecoded.imageSha256);

  const phashEval = await evaluatePaymentProof({
    decoded: recompDecoded,
    buffer: recompressedBuf,
    order: BASE_ORDER,
    storePayment: STORE_PAYMENT,
    historyLookup: history,
    ocrAdapter: makeMockOcr({ transactionRef: '444455556666' }),
    nowMs: NOW_MS,
  });
  assertNeverAutoPaid(phashEval);
  assert.ok(phashEval.flags.some((f) => f.code === 'DUPLICATE_IMAGE_PERCEPTUAL'));
  assert.ok(phashEval.duplicateMatchOrderIds.includes('ord_prev_001'));
});

test('scenario: reused transaction ID (with Persian digits & hyphens) is normalized and flagged critical', async () => {
  const buf = await makeGradientReceiptBuffer('png', 480, 640, 31);
  const decoded = await validateAndDecodeReceiptImage({ buffer: buf, declaredMime: 'image/png', fileName: 'reused.png' });
  assert.equal(decoded.ok, true);
  if (!decoded.ok) return;

  const normRef = normalizeTransactionRef('۹۸۷۶-۵۴۳۲-۱۰۱۲');
  assert.equal(normRef, '987654321012');
  const refHash = hashTransactionRef(normRef);

  const evalRes = await evaluatePaymentProof({
    decoded,
    buffer: buf,
    order: BASE_ORDER,
    storePayment: STORE_PAYMENT,
    historyLookup: makeHistoryLookup([
      {
        receiptId: 'rcpt_other_002',
        orderId: 'ord_other_002',
        orderCode: 'NV-261218-0002',
        txRefHash: refHash,
      },
    ]),
    ocrAdapter: makeMockOcr({ transactionRef: '۹۸۷۶-۵۴۳۲-۱۰۱۲' }),
    nowMs: NOW_MS,
  });

  assertNeverAutoPaid(evalRes);
  assert.equal(evalRes.riskLevel, 'critical');
  assert.ok(evalRes.flags.some((f) => f.code === 'REUSED_TRANSACTION_REF'));
  assert.ok(evalRes.reusedTxRefOrderIds.includes('ord_other_002'));
});

test('scenario: wrong amount and Rial/Toman 10x conversion are handled accurately', async () => {
  const buf = await makeGradientReceiptBuffer('png', 480, 640, 41);
  const decoded = await validateAndDecodeReceiptImage({ buffer: buf, declaredMime: 'image/png', fileName: 'amt.png' });
  assert.equal(decoded.ok, true);
  if (!decoded.ok) return;

  // Wrong amount
  const wrongEval = await evaluatePaymentProof({
    decoded,
    buffer: buf,
    order: BASE_ORDER,
    storePayment: STORE_PAYMENT,
    historyLookup: makeHistoryLookup(),
    ocrAdapter: makeMockOcr({ amount: 150_000, currency: 'IRT' }),
    nowMs: NOW_MS,
  });
  assertNeverAutoPaid(wrongEval);
  assert.equal(wrongEval.comparison.amountMatches, false);
  assert.equal(wrongEval.riskLevel, 'critical');
  assert.ok(wrongEval.flags.some((f) => f.code === 'AMOUNT_MISMATCH'));

  // Explicit Rial amount (15,000,000 IRR === 1,500,000 IRT, no ambiguity)
  const rialEval = await evaluatePaymentProof({
    decoded,
    buffer: buf,
    order: BASE_ORDER,
    storePayment: STORE_PAYMENT,
    historyLookup: makeHistoryLookup(),
    ocrAdapter: makeMockOcr({ amount: 15_000_000, currency: 'IRR' }),
    nowMs: NOW_MS,
  });
  assertNeverAutoPaid(rialEval);
  assert.equal(rialEval.comparison.amountMatches, true);
  assert.equal(rialEval.comparison.amountNormalizedToman, 1_500_000);
  assert.equal(rialEval.comparison.currencyAssumedRialToToman, false);
  assert.ok(!rialEval.flags.some((f) => f.code === 'CURRENCY_AMBIGUOUS'));

  // Unknown currency equal to 10x Toman -> ambiguous flag
  const ambigEval = await evaluatePaymentProof({
    decoded,
    buffer: buf,
    order: BASE_ORDER,
    storePayment: STORE_PAYMENT,
    historyLookup: makeHistoryLookup(),
    ocrAdapter: makeMockOcr({ amount: 15_000_000, currency: 'unknown' }),
    nowMs: NOW_MS,
  });
  assertNeverAutoPaid(ambigEval);
  assert.equal(ambigEval.comparison.currencyAssumedRialToToman, true);
  assert.ok(ambigEval.flags.some((f) => f.code === 'CURRENCY_AMBIGUOUS'));
});

test('scenario: wrong destination card/holder/bank is flagged critical and stays pending_verification', async () => {
  const buf = await makeGradientReceiptBuffer('png', 480, 640, 51);
  const decoded = await validateAndDecodeReceiptImage({ buffer: buf, declaredMime: 'image/png', fileName: 'dest.png' });
  assert.equal(decoded.ok, true);
  if (!decoded.ok) return;

  const evalRes = await evaluatePaymentProof({
    decoded,
    buffer: buf,
    order: BASE_ORDER,
    storePayment: STORE_PAYMENT,
    historyLookup: makeHistoryLookup(),
    ocrAdapter: makeMockOcr({
      destinationCard: '6219-86**-****-1111',
      destinationName: 'شخص ناشناس',
      destinationBank: 'بانک سامان',
    }),
    nowMs: NOW_MS,
  });
  assertNeverAutoPaid(evalRes);
  assert.equal(evalRes.comparison.destinationCardMatches, false);
  assert.equal(evalRes.comparison.destinationHolderMatches, false);
  assert.equal(evalRes.comparison.destinationBankMatches, false);
  assert.equal(evalRes.riskLevel, 'critical');
  assert.ok(evalRes.flags.some((f) => f.code === 'DESTINATION_MISMATCH'));
});

test('scenario: expired order is detected by both isOrderReservationExpired and evaluatePaymentProof', async () => {
  const expiredOrder = {
    ...BASE_ORDER,
    reservationExpiresAt: '2026-12-20T11:00:00.000Z',
  };
  assert.equal(isOrderReservationExpired(expiredOrder, NOW_MS), true);
  assert.equal(isOrderReservationExpired({ ...BASE_ORDER, status: 'expired' }, NOW_MS), true);
  assert.equal(isOrderReservationExpired(BASE_ORDER, NOW_MS), false);

  const buf = await makeGradientReceiptBuffer('png', 480, 640, 61);
  const decoded = await validateAndDecodeReceiptImage({ buffer: buf, declaredMime: 'image/png', fileName: 'exp.png' });
  assert.equal(decoded.ok, true);
  if (!decoded.ok) return;

  const evalRes = await evaluatePaymentProof({
    decoded,
    buffer: buf,
    order: expiredOrder,
    storePayment: STORE_PAYMENT,
    historyLookup: makeHistoryLookup(),
    ocrAdapter: makeMockOcr(),
    nowMs: NOW_MS,
  });
  assertNeverAutoPaid(evalRes);
  assert.equal(evalRes.comparison.orderExpired, true);
  assert.equal(evalRes.riskLevel, 'critical');
  assert.ok(evalRes.flags.some((f) => f.code === 'ORDER_EXPIRED'));
});

test('scenario: genuine-looking receipt with 100% matching fields and NO bank credit stays pending_verification', async () => {
  const buf = await makeGradientReceiptBuffer('png', 480, 640, 71);
  const decoded = await validateAndDecodeReceiptImage({ buffer: buf, declaredMime: 'image/png', fileName: 'clean.png' });
  assert.equal(decoded.ok, true);
  if (!decoded.ok) return;

  const evalRes = await evaluatePaymentProof({
    decoded,
    buffer: buf,
    order: BASE_ORDER,
    storePayment: STORE_PAYMENT,
    historyLookup: makeHistoryLookup(),
    ocrAdapter: makeMockOcr(),
    nowMs: NOW_MS,
  });

  // Even with EVERY extracted field matching perfectly:
  assert.equal(evalRes.comparison.amountMatches, true);
  assert.equal(evalRes.comparison.destinationCardMatches, true);
  assert.equal(evalRes.comparison.destinationHolderMatches, true);
  assert.equal(evalRes.comparison.destinationBankMatches, true);
  assert.equal(evalRes.comparison.dateWithinOrderWindow, true);
  assert.equal(evalRes.comparison.orderExpired, false);
  // HARD INVARIANT: STILL pending_verification, NOT paid!
  assertNeverAutoPaid(evalRes);
});

// ---------------------------------------------------------------------------
// 3. Admin Manual Bank-Credit Confirmation Gate
// ---------------------------------------------------------------------------
test('validateAdminPaymentConfirmation enforces manual bank check, valid ref, unique txRef, and prevents duplicates', () => {
  const base = {
    orderId: 'ord_001',
    orderStatus: 'payment_under_review',
    currentPaymentStatus: 'pending_verification',
    adminUid: 'admin_uid_12345',
    bankCreditVerified: true,
    verificationMethod: 'manual_bank_account_check',
    paymentRef: '۹۹۸۸-۷۷۶۶-۵۵۴۴',
    existingTxRefClaimOrderId: null as string | null,
  };

  // Valid manual check passes
  const okRes = validateAdminPaymentConfirmation(base);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.normalizedRef, '998877665544');
  assert.match(okRes.txRefHash || '', /^[a-f0-9]{64}$/);

  // Missing bankCreditVerified fails
  assert.equal(validateAdminPaymentConfirmation({ ...base, bankCreditVerified: false }).ok, false);

  // Forbidden OCR/AI/image confirmation methods fail
  for (const method of ['ocr_auto', 'ai_vision', 'receipt_image', 'telegram_photo', 'auto_approve']) {
    const bad = validateAdminPaymentConfirmation({ ...base, verificationMethod: method });
    assert.equal(bad.ok, false, `method ${method} must be blocked`);
  }

  // Missing or too short paymentRef fails
  assert.equal(validateAdminPaymentConfirmation({ ...base, paymentRef: '' }).ok, false);
  assert.equal(validateAdminPaymentConfirmation({ ...base, paymentRef: '12' }).ok, false);

  // Duplicate confirmation on already-paid order fails
  assert.equal(
    validateAdminPaymentConfirmation({ ...base, currentPaymentStatus: 'paid' }).ok,
    false
  );

  // Reused transaction ref belonging to another order fails
  assert.equal(
    validateAdminPaymentConfirmation({ ...base, existingTxRefClaimOrderId: 'ord_other_999' }).ok,
    false
  );
});

// ---------------------------------------------------------------------------
// 4. Client SDK Transaction Test (approvePaymentTx / rejectPaymentTx) via stubbed bundle
// ---------------------------------------------------------------------------
test('approvePaymentTx atomically claims paymentTransactionRefs, blocks reused refs, and rejects unverified calls', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-tx-test-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const firebaseStubPath = path.join(tmpDir, 'firebaseStub.mjs');
  fs.writeFileSync(
    firebaseStubPath,
    `export const db = { __stub: true };
export async function assertActiveAdminFirebaseSession() { return { ok: true, uid: 'admin_stub_uid' }; }`,
    'utf8'
  );
  const brandStubPath = path.join(tmpDir, 'brandStub.mjs');
  fs.writeFileSync(
    brandStubPath,
    `export function normalizeOrderStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'new') return 'awaiting_admin_confirmation';
  if (s === 'canceled') return 'cancelled';
  return s || 'awaiting_admin_confirmation';
}`,
    'utf8'
  );
  const fsStubPath = path.join(tmpDir, 'firestoreStub.mjs');
  fs.writeFileSync(
    fsStubPath,
    `export function doc(_db, ...segs) { return { path: segs.join('/') }; }
export function runTransaction() { throw new Error('use injected runTransactionFn'); }
export function serverTimestamp() { return { _methodName: 'serverTimestamp' }; }
export const Timestamp = { fromDate: (d) => d };`,
    'utf8'
  );

  const outFile = path.join(tmpDir, 'orderTransactions.mjs');
  await esbuild({
    entryPoints: [path.resolve('src/services/orderTransactions.js')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: outFile,
    plugins: [
      {
        name: 'stub-aliases',
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/firebase$/ }, () => ({ path: firebaseStubPath }));
          build.onResolve({ filter: /^@\/lib\/brand$/ }, () => ({ path: brandStubPath }));
          build.onResolve({ filter: /^firebase\/firestore$/ }, () => ({ path: fsStubPath }));
        },
      },
    ],
  });

  const { approvePaymentTx, rejectPaymentTx } = await import(`file://${outFile}`);

  const trackKey = 'a'.repeat(64);
  const store = new Map<string, Record<string, any>>([
    [
      'orders/ord_tx_1',
      {
        orderCode: 'NV-261220-1001',
        status: 'payment_under_review',
        paymentStatus: 'pending_verification',
        trackKey,
        paymentProofId: 'rcpt_tx_1',
        total: 1_500_000,
        statusHistory: [],
      },
    ],
    [
      'orders/ord_tx_2',
      {
        orderCode: 'NV-261220-1002',
        status: 'payment_under_review',
        paymentStatus: 'pending_verification',
        total: 1_200_000,
        statusHistory: [],
      },
    ],
    [
      `orderTrackers/${trackKey}`,
      { trackKey, orderId: 'ord_tx_1', orderCode: 'NV-261220-1001', status: 'payment_under_review', paymentStatus: 'pending_verification' },
    ],
    [
      'paymentReceipts/rcpt_tx_1',
      { receiptId: 'rcpt_tx_1', orderId: 'ord_tx_1', status: 'pending_verification', bankCreditVerified: false },
    ],
  ]);

  const fakeDocFn = (_db: any, ...segs: string[]) => ({ path: segs.join('/') });
  const fakeRunTx = async (_db: any, fn: (tx: any) => Promise<any>) => {
    const writes: Array<() => void> = [];
    const tx = {
      async get(ref: { path: string }) {
        const data = store.get(ref.path);
        return { exists: () => data !== undefined, data: () => data };
      },
      set(ref: { path: string }, data: any) {
        writes.push(() => store.set(ref.path, { ...data }));
      },
      update(ref: { path: string }, patch: any) {
        writes.push(() => {
          const cur = store.get(ref.path) || {};
          store.set(ref.path, { ...cur, ...patch });
        });
      },
    };
    const res = await fn(tx);
    for (const w of writes) w();
    return res;
  };
  const baseDeps = {
    database: {},
    docFn: fakeDocFn,
    runTransactionFn: fakeRunTx,
    serverTimestampFn: () => ({ _methodName: 'serverTimestamp' }),
    timestampFromDateFn: (d: Date) => d,
    authGuardFn: async () => ({ ok: true, uid: 'admin_uid_verified' }),
  };

  // Rejects without bankCreditVerified
  await assert.rejects(
    () =>
      approvePaymentTx('ord_tx_1', {
        ...baseDeps,
        paymentRef: 'TX123456',
        verificationMethod: 'manual_bank_account_check',
        bankCreditVerified: false,
      }),
    /بانکی/
  );

  // Rejects forbidden method
  await assert.rejects(
    () =>
      approvePaymentTx('ord_tx_1', {
        ...baseDeps,
        paymentRef: 'TX123456',
        verificationMethod: 'ocr_auto',
        bankCreditVerified: true,
      }),
    /روش تأیید/
  );

  // Valid manual approval succeeds atomically
  const approved = await approvePaymentTx('ord_tx_1', {
    ...baseDeps,
    paymentRef: '۱۲۳۴-۵۶۷۸-۹۰۱۲',
    verificationMethod: 'manual_bank_account_check',
    bankCreditVerified: true,
  });
  assert.equal(approved.ok, true);
  assert.equal(approved.paymentStatus, 'paid');
  assert.equal(approved.paymentVerifiedByUid, 'admin_uid_verified');
  assert.equal(approved.paymentVerificationMethod, 'manual_bank_account_check');
  assert.equal(store.get('orders/ord_tx_1')?.paymentBankCreditVerified, true);
  assert.equal(store.get('paymentReceipts/rcpt_tx_1')?.status, 'approved');
  assert.equal(store.get('paymentReceipts/rcpt_tx_1')?.bankCreditVerified, true);
  assert.ok(store.has(`paymentTransactionRefs/${approved.paymentTxRefHash}`));

  // Same paymentRef on a SECOND order is BLOCKED
  await assert.rejects(
    () =>
      approvePaymentTx('ord_tx_2', {
        ...baseDeps,
        paymentRef: '123456789012',
        verificationMethod: 'bank_statement_reconciliation',
        bankCreditVerified: true,
      }),
    /قبلاً برای سفارش/
  );
  assert.equal(store.get('orders/ord_tx_2')?.paymentStatus, 'pending_verification');

  // rejectPaymentTx marks linked receipt rejected
  store.set('paymentReceipts/rcpt_tx_2', {
    receiptId: 'rcpt_tx_2',
    orderId: 'ord_tx_2',
    status: 'pending_verification',
    bankCreditVerified: false,
  });
  store.get('orders/ord_tx_2')!.paymentProofId = 'rcpt_tx_2';
  const rejected = await rejectPaymentTx('ord_tx_2', {
    ...baseDeps,
    reason: 'واریزی در حساب بانکی یافت نشد',
  });
  assert.equal(rejected.ok, true);
  assert.equal(store.get('paymentReceipts/rcpt_tx_2')?.status, 'rejected');
  assert.equal(store.get('orders/ord_tx_2')?.paymentStatus, 'rejected');
});

// ---------------------------------------------------------------------------
// 5. Static Security Assertions on Server Telegram Handler & Rules
// ---------------------------------------------------------------------------
test('server.ts receipt flow never auto-sets paid and protects Telegram callbacks', () => {
  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  const rulesSrc = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');

  // Receipt flow uses PENDING_VERIFICATION_STATUS and validates with sharp
  assert.match(serverSrc, /validateAndDecodeReceiptImage/);
  assert.match(serverSrc, /evaluatePaymentProof/);
  assert.match(serverSrc, /paymentStatus:\s*PENDING_VERIFICATION_STATUS/);
  assert.match(serverSrc, /isOrderReservationExpired/);

  // Telegram callback verifies sender identity (private match, group getChatMember, bot block, optional allowlist)
  assert.match(serverSrc, /TELEGRAM_ADMIN_USER_IDS/);
  assert.match(serverSrc, /tgGetChatMember/);
  assert.match(serverSrc, /timingSafeCompareStrings/);

  // Firestore rules enforce strict manual bank-credit verification and immutable transaction refs
  assert.match(rulesSrc, /incoming\(\)\.paymentBankCreditVerified\s*==\s*true/);
  assert.match(rulesSrc, /incoming\(\)\.paymentVerifiedByUid\s*==\s*request\.auth\.uid/);
  assert.match(rulesSrc, /match\s+\/paymentTransactionRefs\/\{refHash\}/);
  assert.match(rulesSrc, /allow\s+update,\s*delete:\s*if\s+false/);
});
