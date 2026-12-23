import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';

import {
  deliverCustomerPaymentRequest,
  hashTelegramLinkToken,
  mapTelegramErrorToPersian,
  sanitizeTelegramErrorCode,
  sendTelegramWithRetry,
  summarizeOrderPaymentLogs,
  validateTelegramLinkAttempt,
  type TelegramCustomerFlowDeps,
} from '../server/telegramCustomerFlow.ts';
import {
  buildCustomerPaymentConfirmedMessage,
  buildCustomerShippedMessage,
} from '../server/telegram.ts';
import {
  validateAndDecodeReceiptImage,
  evaluatePaymentProof,
  validateAdminPaymentConfirmation,
} from '../server/paymentProof.ts';

function makeValidPngBuffer(width = 80, height = 80): Buffer {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = (x * 7) % 255;
    row[2 + x * 3] = 180;
    row[3 + x * 3] = 210;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function createFakeStore(overrides: Partial<TelegramCustomerFlowDeps> = {}) {
  const docs = new Map<string, Record<string, unknown>>();
  const sentMessages: Array<{ token: string; chatId: string | number; text: string }> = [];
  let seq = 1000;

  const deps: TelegramCustomerFlowDeps = {
    firestoreRestGet: async (docPath) => {
      const clean = decodeURIComponent(docPath);
      const data = docs.get(clean);
      if (!data) return { status: 404, data: null };
      return { status: 200, data };
    },
    createTelegramLogIdempotent: async (eventId, type, _token, orderId = '', status = 'sent') => {
      const key = `telegramLogs/${eventId}`;
      if (docs.has(key)) return 'duplicate';
      docs.set(key, {
        eventId,
        type,
        orderId,
        status,
        createdAt: new Date(Date.now() + seq++).toISOString(),
      });
      return 'created';
    },
    getBankPaymentSettings: async () => ({
      complete: true,
      cardNumber: '6037991122334455',
      cardHolder: 'تست نوا اسپرت',
      bankName: 'بانک ملی',
    }),
    getTelegramToken: () => '123456789:synthetic_TEST_TOKEN_0000000000000',
    getPublicStorePhone: async () => '09120000000',
    sendText: async (token, chatId, text) => {
      sentMessages.push({ token, chatId, text });
      return { ok: true, messageId: 700 + sentMessages.length };
    },
    sleep: async () => {},
    nowMs: () => 1_700_000_000_000,
    ...overrides,
  };

  return { docs, sentMessages, deps };
}

test('Scenario 1: Customer who never started the bot gets customer_not_linked and sentinel log', async () => {
  const { docs, sentMessages, deps } = createFakeStore();
  const res = await deliverCustomerPaymentRequest(deps, {
    orderId: 'ord_syn_1',
    order: {
      orderCode: 'NV-SYN-001',
      status: 'awaiting_payment',
      paymentStatus: 'unpaid',
      total: 1_500_000,
      telegramChatId: '',
    },
    bearerToken: 'fake',
  });
  assert.equal(res.state, 'customer_not_linked');
  assert.equal(res.customerLinked, false);
  assert.equal(res.customerNotified, false);
  assert.equal(sentMessages.length, 0);
  assert.ok(docs.has('telegramLogs/cust-card-unlinked-ord_syn_1'));
});

test('Scenario 2 & 3: Deep link /start <TOKEN> validates private chat and valid order token', () => {
  const rawToken = crypto.randomBytes(24).toString('base64url');
  const tokenHash = hashTelegramLinkToken(rawToken);
  assert.equal(tokenHash.length, 64);

  const now = Date.parse('2026-12-23T12:00:00Z');
  const check = validateTelegramLinkAttempt({
    chatType: 'private',
    startPayload: rawToken,
    telegramUserId: '551122',
    linkDoc: {
      orderId: 'ord_syn_2',
      used: false,
      expiresAt: '2026-12-24T12:00:00Z',
    },
    orderDoc: {
      orderCode: 'NV-SYN-002',
      status: 'awaiting_admin_confirmation',
      paymentStatus: 'unpaid',
      telegramUserId: '',
    },
    nowMs: now,
  });
  assert.equal(check.ok, true);
  assert.equal(check.action, 'link');
});

test('Scenario 4: Expired and reused deep-link tokens are rejected', () => {
  const rawToken = crypto.randomBytes(24).toString('base64url');
  const now = Date.parse('2026-12-23T12:00:00Z');

  const expired = validateTelegramLinkAttempt({
    chatType: 'private',
    startPayload: rawToken,
    telegramUserId: '551122',
    linkDoc: { orderId: 'ord_syn_4', used: false, expiresAt: '2026-12-22T12:00:00Z' },
    orderDoc: { status: 'awaiting_payment', paymentStatus: 'unpaid' },
    nowMs: now,
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, 'token_expired');

  const reusedDifferentUser = validateTelegramLinkAttempt({
    chatType: 'private',
    startPayload: rawToken,
    telegramUserId: '999999',
    linkDoc: {
      orderId: 'ord_syn_4',
      used: true,
      telegramUserId: '551122',
      expiresAt: '2026-12-24T12:00:00Z',
    },
    orderDoc: { status: 'awaiting_payment', paymentStatus: 'unpaid', telegramUserId: '551122' },
    nowMs: now,
  });
  assert.equal(reusedDifferentUser.ok, false);
  assert.equal(reusedDifferentUser.code, 'order_bound_to_other_user');

  const reusedUnbound = validateTelegramLinkAttempt({
    chatType: 'private',
    startPayload: rawToken,
    telegramUserId: '551122',
    linkDoc: { orderId: 'ord_syn_4', used: true, expiresAt: '2026-12-24T12:00:00Z' },
    orderDoc: { status: 'awaiting_payment', paymentStatus: 'unpaid', telegramUserId: '' },
    nowMs: now,
  });
  assert.equal(reusedUnbound.ok, false);
  assert.equal(reusedUnbound.code, 'token_already_used');

  const reusedSameLinkedUser = validateTelegramLinkAttempt({
    chatType: 'private',
    startPayload: rawToken,
    telegramUserId: '551122',
    linkDoc: {
      orderId: 'ord_syn_4',
      used: true,
      telegramUserId: '551122',
      expiresAt: '2026-12-24T12:00:00Z',
    },
    orderDoc: { status: 'awaiting_payment', paymentStatus: 'unpaid', telegramUserId: '551122' },
    nowMs: now,
  });
  assert.equal(reusedSameLinkedUser.ok, true);
  assert.equal(reusedSameLinkedUser.action, 'already_linked_same_user');
});

test('Scenario 5 & 14: Wrong user order hijack and non-private group chat are rejected', () => {
  const rawToken = crypto.randomBytes(24).toString('base64url');
  const now = Date.parse('2026-12-23T12:00:00Z');

  const groupChat = validateTelegramLinkAttempt({
    chatType: 'group',
    startPayload: rawToken,
    telegramUserId: '551122',
    linkDoc: { orderId: 'ord_syn_5', used: false, expiresAt: '2026-12-24T12:00:00Z' },
    orderDoc: { status: 'awaiting_payment', paymentStatus: 'unpaid' },
    nowMs: now,
  });
  assert.equal(groupChat.ok, false);
  assert.equal(groupChat.code, 'non_private_chat');

  const hijack = validateTelegramLinkAttempt({
    chatType: 'private',
    startPayload: rawToken,
    telegramUserId: '888888',
    linkDoc: { orderId: 'ord_syn_5', used: false, expiresAt: '2026-12-24T12:00:00Z' },
    orderDoc: { status: 'awaiting_payment', paymentStatus: 'unpaid', telegramUserId: '111111' },
    nowMs: now,
  });
  assert.equal(hijack.ok, false);
  assert.equal(hijack.code, 'order_bound_to_other_user');
});

test('Scenario 6 & 12: Valid receipt keeps paymentStatus pending_verification until manual bank-credit verification', async () => {
  const png = makeValidPngBuffer(480, 640);
  const decoded = await validateAndDecodeReceiptImage({
    buffer: png,
    declaredMime: 'image/png',
    fileName: 'receipt.png',
  });
  assert.equal(decoded.ok, true);
  if (!decoded.ok) return;

  const evalRes = await evaluatePaymentProof({
    decoded,
    buffer: png,
    order: {
      orderId: 'ord_syn_6',
      orderCode: 'NV-SYN-006',
      totalToman: 1_500_000,
      createdAt: '2026-12-23T11:30:00Z',
      status: 'awaiting_payment',
      paymentStatus: 'unpaid',
    },
    storePayment: {
      cardNumber: '6037991122334455',
      cardHolder: 'تست نوا اسپرت',
      bankName: 'بانک ملی',
    },
    historyLookup: {
      findBySha256: async () => [],
      findByTxRefHash: async () => [],
      listRecentHashes: async () => [],
    },
    ocrAdapter: {
      extract: async () => ({
        isReceiptLike: true,
        receiptCategory: 'bank_receipt',
        detectedSubject: 'کارت به کارت',
        amount: 1_500_000,
        currency: 'toman',
        transactionDateIso: '2026-12-23T11:55:00Z',
        destinationCard: '603799******4455',
        destinationName: 'تست نوا اسپرت',
        destinationBank: 'بانک ملی',
        transactionRef: '9988776655',
        rawConfidence: 0.9,
        suspiciousVisualSignals: [],
      }),
    },
    nowMs: Date.parse('2026-12-23T12:00:00Z'),
  });
  // Receipt analysis can never auto-confirm payment; admin bank-credit check stays mandatory
  assert.equal(evalRes.resultingPaymentStatus, 'pending_verification');

  const blockedWithoutBankCheck = validateAdminPaymentConfirmation({
    paymentRef: '9988776655',
    verificationMethod: 'manual_bank_account_check',
    bankCreditVerified: false,
    adminUid: 'admin_uid_1',
    existingTxRefClaimOrderId: null,
  });
  assert.equal(blockedWithoutBankCheck.ok, false);

  const serverSrc = fs.readFileSync('server.ts', 'utf8');
  assert.ok(serverSrc.includes('paymentStatus: PENDING_VERIFICATION_STATUS'));
  assert.ok(serverSrc.includes('paymentBankCreditVerified: false'));
  assert.ok(!serverSrc.includes('receipt_received_paid'));
});

test('Scenario 7: Unrelated / corrupted image bytes are rejected', async () => {
  const garbage = Buffer.from('not-an-image-just-random-bytes-1234567890');
  const res = await validateAndDecodeReceiptImage({
    buffer: garbage,
    declaredMime: 'image/jpeg',
    fileName: 'corrupt.jpg',
  });
  assert.equal(res.ok, false);
});

test('Scenario 8 & 11: Approval after linking sends once and persistent sentinel blocks duplicates; forceResend logs resend', async () => {
  const { docs, sentMessages, deps } = createFakeStore();
  const order = {
    orderCode: 'NV-SYN-008',
    status: 'awaiting_payment',
    paymentStatus: 'unpaid',
    total: 2_300_000,
    telegramChatId: '551122',
  };

  const first = await deliverCustomerPaymentRequest(deps, {
    orderId: 'ord_syn_8',
    order,
    bearerToken: 'fake',
  });
  assert.equal(first.state, 'sent');
  assert.equal(first.duplicate, false);
  assert.equal(first.customerNotified, true);
  assert.equal(sentMessages.length, 1);
  assert.ok(docs.has('telegramLogs/cust-card-ord_syn_8'));
  assert.ok(sentMessages[0].text.includes('6037'));

  const dup = await deliverCustomerPaymentRequest(deps, {
    orderId: 'ord_syn_8',
    order,
    bearerToken: 'fake',
  });
  assert.equal(dup.state, 'sent');
  assert.equal(dup.duplicate, true);
  assert.equal(sentMessages.length, 1);

  const resend = await deliverCustomerPaymentRequest(deps, {
    orderId: 'ord_syn_8',
    order,
    bearerToken: 'fake',
    forceResend: true,
  });
  assert.equal(resend.state, 'sent');
  assert.equal(resend.duplicate, false);
  assert.equal(resend.resent, true);
  assert.equal(sentMessages.length, 2);
});

test('Scenario 9: Order approved before linking delivers automatically once customer links later', async () => {
  const { sentMessages, deps } = createFakeStore();
  const unlinked = await deliverCustomerPaymentRequest(deps, {
    orderId: 'ord_syn_9',
    order: {
      orderCode: 'NV-SYN-009',
      status: 'awaiting_payment',
      paymentStatus: 'unpaid',
      total: 980_000,
      telegramChatId: '',
    },
    bearerToken: 'fake',
  });
  assert.equal(unlinked.state, 'customer_not_linked');
  assert.equal(sentMessages.length, 0);

  const afterLink = await deliverCustomerPaymentRequest(deps, {
    orderId: 'ord_syn_9',
    order: {
      orderCode: 'NV-SYN-009',
      status: 'awaiting_payment',
      paymentStatus: 'unpaid',
      total: 980_000,
      telegramChatId: '774411',
    },
    bearerToken: 'fake',
  });
  assert.equal(afterLink.state, 'sent');
  assert.equal(afterLink.customerNotified, true);
  assert.equal(sentMessages.length, 1);
});

test('Scenario 10: Transient failure retries and succeeds; permanent bot_blocked stops without retry and redacts secrets', async () => {
  let transientCalls = 0;
  const retryRes = await sendTelegramWithRetry(
    async () => {
      transientCalls++;
      if (transientCalls < 2) return { ok: false, error: 'HTTP 502 network_error' };
      return { ok: true, messageId: 991 };
    },
    { maxAttempts: 3, baseDelayMs: 0 }
  );
  assert.equal(retryRes.ok, true);
  assert.equal(retryRes.attempts, 2);
  assert.equal(transientCalls, 2);

  let permCalls = 0;
  const { docs, deps } = createFakeStore({
    sendText: async () => {
      permCalls++;
      return { ok: false, error: 'Forbidden: bot was blocked by the user https://api.telegram.org/bot123456:SECRETTOKENABCDEFGH12345/sendMessage' };
    },
  });
  const failRes = await deliverCustomerPaymentRequest(deps, {
    orderId: 'ord_syn_10',
    order: {
      orderCode: 'NV-SYN-010',
      status: 'awaiting_payment',
      paymentStatus: 'unpaid',
      total: 1_100_000,
      telegramChatId: '332211',
    },
    bearerToken: 'fake',
  });
  assert.equal(failRes.state, 'failed');
  assert.equal(failRes.customerNotified, false);
  assert.equal(permCalls, 1);
  assert.equal(failRes.error, 'bot_blocked');
  assert.ok(!String(failRes.errorMessageFa || '').includes('SECRETTOKEN'));
  assert.ok(String(mapTelegramErrorToPersian('bot_blocked') || '').includes('مسدود'));

  const sanitized = sanitizeTelegramErrorCode('error bot 123456789:AAHfakeSecretTokenValue1234567890 failed');
  assert.ok(!sanitized.includes('AAHfakeSecretTokenValue'));

  const summary = summarizeOrderPaymentLogs({
    orderId: 'ord_syn_10',
    customerLinked: true,
    orderStatus: 'awaiting_payment',
    paymentStatus: 'unpaid',
    logs: Array.from(docs.values()),
  });
  assert.equal(summary.state, 'failed');
  assert.equal(summary.lastError, 'bot_blocked');
  assert.equal(summary.canResend, true);
});

test('Scenario 13: Payment confirmation and shipping messages contain order details in Persian', () => {
  const paidMsg = buildCustomerPaymentConfirmedMessage({
    orderCode: 'NV-SYN-013',
    paymentRef: '9988776655',
  });
  assert.ok(paidMsg.includes('NV-SYN-013'));
  assert.ok(paidMsg.includes('تأیید'));

  const shipMsg = buildCustomerShippedMessage({
    orderCode: 'NV-SYN-013',
    carrier: 'پست پیشتاز',
    trackingCode: '123456789012345678901234',
  });
  assert.ok(shipMsg.includes('NV-SYN-013'));
  assert.ok(shipMsg.includes('123456789012345678901234'));
  assert.ok(shipMsg.includes('پست پیشتاز'));
});
