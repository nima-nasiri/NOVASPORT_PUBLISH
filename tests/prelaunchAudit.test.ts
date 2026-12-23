import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build as esbuild } from 'esbuild';

import {
  parseTomanInput,
  formatToman,
  validateIranPostalCode,
  validateCheckoutPhone,
  validateCheckoutAddress,
} from '../src/lib/currency.js';
import {
  parseSizeChart,
  recommend,
  isSizeAvailable,
  totalStock,
} from '../src/lib/sizeEngine.js';
import { executeDeleteProduct } from '../server/productDelete.ts';
import { evaluateAdminDeactivationPolicy } from '../server/adminsPolicy.ts';
import { tgGetChatMember } from '../server/telegram.ts';

async function loadBundledModules() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-p2-'));
  const fbStub = path.join(tmpDir, 'firebaseStub.mjs');
  const fsStub = path.join(tmpDir, 'firestoreStub.mjs');
  const txOut = path.join(tmpDir, 'orderTransactions.mjs');
  const cartOut = path.join(tmpDir, 'cartSync.mjs');

  fs.writeFileSync(
    fbStub,
    `export const db = {}; export const assertActiveAdminFirebaseSession = async () => ({ uid: 'admin_1' });\n`
  );
  fs.writeFileSync(
    fsStub,
    `export const doc = () => ({}); export const runTransaction = async () => { throw new Error('use stub'); }; export const serverTimestamp = () => ({ _methodName: 'serverTimestamp' }); export const Timestamp = { fromDate: (d) => ({ seconds: Math.floor(d.getTime() / 1000), toMillis: () => d.getTime() }) };\n`
  );

  const aliasPlugin = {
    name: 'nova-aliases',
    setup(build: any) {
      build.onResolve({ filter: /^@\/lib\/firebase$/ }, () => ({ path: fbStub }));
      build.onResolve({ filter: /^firebase\/firestore$/ }, () => ({ path: fsStub }));
      build.onResolve({ filter: /^@\/lib\// }, (args: any) => ({
        path: path.resolve('src/lib', `${args.path.slice('@/lib/'.length)}.js`),
      }));
    },
  };

  await esbuild({
    entryPoints: [path.resolve('src/services/orderTransactions.js')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: txOut,
    plugins: [aliasPlugin],
  });
  await esbuild({
    entryPoints: [path.resolve('src/lib/cartSync.js')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: cartOut,
    plugins: [aliasPlugin],
  });

  const [orderTx, cartSync] = await Promise.all([
    import(`file://${txOut}`),
    import(`file://${cartOut}`),
  ]);
  return { orderTx, cartSync, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

function makeFakeFirestore(seed: Record<string, Record<string, any>>) {
  const store = new Map<string, Record<string, any>>();
  for (const [k, v] of Object.entries(seed)) {
    store.set(k, { ...v });
  }
  const makeRef = (key: string) => ({ path: key, id: key.split('/').pop() || key });
  const docFn = (_db: any, ...segments: string[]) => makeRef(segments.join('/'));
  const serverTimestampFn = () => ({ _methodName: 'serverTimestamp', toMillis: () => Date.now() });
  const timestampFromDateFn = (d: Date) => ({
    seconds: Math.floor(d.getTime() / 1000),
    toMillis: () => d.getTime(),
  });
  const runTransactionFn = async (_db: any, fn: (tx: any) => Promise<any>) => {
    const writes: Array<{ path: string; patch: Record<string, any> }> = [];
    const tx = {
      get: async (ref: { path: string }) => {
        const cur = store.get(ref.path);
        return {
          exists: () => cur !== undefined,
          data: () => (cur !== undefined ? { ...cur } : undefined),
        };
      },
      update: (ref: { path: string }, patch: Record<string, any>) => {
        writes.push({ path: ref.path, patch: { ...patch } });
      },
    };
    const result = await fn(tx);
    for (const w of writes) {
      const prev = store.get(w.path) || {};
      store.set(w.path, { ...prev, ...w.patch });
    }
    return result;
  };
  return { store, docFn, runTransactionFn, serverTimestampFn, timestampFromDateFn };
}

test('pricing: parseTomanInput accepts integer toman and rejects decimals/negatives/invalid strings', () => {
  assert.deepEqual(parseTomanInput('۲٬۹۵۰٬۰۰۰'), { ok: true, value: 2_950_000 });
  assert.deepEqual(parseTomanInput('2.950.000 تومان'), { ok: true, value: 2_950_000 });
  assert.deepEqual(parseTomanInput(1_450_000), { ok: true, value: 1_450_000 });
  assert.equal(parseTomanInput('2.95').ok, false);
  assert.equal(parseTomanInput('-50000').ok, false);
  assert.equal(parseTomanInput('abc').ok, false);
  assert.equal(formatToman(2_950_000), '2,950,000 تومان');
});

test('checkout validation: postal code 10 digits, phone >= 10 digits, address >= 5 chars', () => {
  assert.deepEqual(validateIranPostalCode('۹۱۸۷۶-۵۴۳۲۱'), {
    ok: true,
    value: '9187654321',
    error: '',
  });
  assert.equal(validateIranPostalCode('12345').ok, false);
  assert.equal(validateIranPostalCode('12345678901').ok, false);
  assert.equal(validateIranPostalCode('12345abc90').ok, false);

  assert.equal(validateCheckoutPhone('۰۹۱۵۵۸۳۴۱۱۷').ok, true);
  assert.equal(validateCheckoutPhone('0915').ok, false);
  assert.equal(validateCheckoutPhone('').ok, false);

  assert.equal(validateCheckoutAddress('مشهد، بلوار سیدرضی، پلاک ۱۰').ok, true);
  assert.equal(validateCheckoutAddress('abcd').ok, false);
  assert.equal(validateCheckoutAddress('   ').ok, false);
});

test('size engine: measurement suggestions never override zero stock or inactive variants', () => {
  const product = {
    id: 'prod-1',
    sizes: ['S', 'M', 'L'],
    variants: [
      { variantId: 'v-s', size: 'S', color: 'مشکی', sku: 'S-BLK', stock: 3, active: true },
      { variantId: 'v-m', size: 'M', color: 'مشکی', sku: 'M-BLK', stock: 0, active: true },
      { variantId: 'v-l', size: 'L', color: 'مشکی', sku: 'L-BLK', stock: 4, active: false },
    ],
    sizeChart: {
      measure_type: 'body',
      fields: ['waist', 'hip'],
      rows: [
        { size: 'S', waist: [68, 72], hip: [90, 94], stock: 3 },
        { size: 'M', waist: [73, 77], hip: [95, 99], stock: 0 },
        { size: 'L', waist: [78, 84], hip: [100, 106], stock: 4 },
      ],
    },
  };
  const chart = parseSizeChart(product.sizeChart);
  assert.equal(isSizeAvailable(product, 'M', 'مشکی'), false);
  assert.equal(isSizeAvailable(product, 'L', 'مشکی'), false);
  assert.equal(totalStock(product), 3);

  const rec = recommend(chart, { waist: 75, hip: 97 }, 'normal', product, 'مشکی');
  assert.equal(rec.options.some((o: any) => o.size === 'M'), false);
  assert.equal(rec.options.some((o: any) => o.size === 'L'), false);
  assert.ok(rec.options.every((o: any) => o.available === true));
});

test('cart sync, order transactions, discount usageLimit, and state transitions', async () => {
  const { orderTx, cartSync, cleanup } = await loadBundledModules();
  try {
    // 1) Cart sync
    const outRes = cartSync.resolveAddItemDecision([], { product_id: 'p1', size: 'M', color: 'مشکی', qty: 1, maxStock: 0 });
    assert.equal(outRes.ok, false);
    assert.equal(outRes.reason, 'out_of_stock');

    const clampRes = cartSync.resolveSetQtyDecision(
      [{ key: 'p1|v1|M|مشکی', product_id: 'p1', variantId: 'v1', size: 'M', color: 'مشکی', qty: 1, maxStock: 2 }],
      'p1|v1|M|مشکی',
      9
    );
    assert.equal(clampRes.nextItems[0].qty, 2);
    assert.equal(clampRes.clampedAtMax, true);

    const reconciled = cartSync.reconcileCartWithCatalog(
      [{ product_id: 'p1', variantId: 'v1', size: 'M', color: 'مشکی', qty: 5, price: 100_000 }],
      new Map([
        [
          'p1',
          {
            id: 'p1',
            active: true,
            deleted: false,
            name: 'تیشرت تست',
            price: 150_000,
            variants: [{ variantId: 'v1', size: 'M', color: 'مشکی', stock: 2, active: true }],
          },
        ],
      ])
    );
    assert.equal(reconciled.nextItems[0].price, 150_000);
    assert.equal(reconciled.nextItems[0].qty, 2);

    // 2) approveOrderRequestTx atomically decrements stock AND increments discount usageCount
    const trackKey = 'a'.repeat(64);
    const ts = { seconds: 1700000000, toMillis: () => 1700000000 * 1000 };
    const fake1 = makeFakeFirestore({
      'orders/ord_1': {
        orderCode: 'NS-1001',
        clientRef: 'client_ref_123456',
        customerUid: 'guest_abc123',
        trackKey,
        itemIds: ['item_1'],
        customerName: 'مشتری تست',
        phone: '09155834117',
        address: 'مشهد، بلوار سیدرضی، پلاک ۱',
        postalCode: '9187654321',
        status: 'awaiting_admin_confirmation',
        paymentStatus: 'unpaid',
        shippingMethod: 'post',
        shippingCost: 0,
        discountCode: 'SAVE10',
        discountAmount: 20_000,
        subtotal: 200_000,
        total: 180_000,
        stockReserved: false,
        stockReleased: false,
        reservationMinutes: 60,
        reservationExpiresAt: ts,
        createdAt: ts,
        updatedAt: ts,
      },
      'orderItems/item_1': {
        orderId: 'ord_1',
        productId: 'prod_1',
        variantId: 'var_m',
        productName: 'لگ تست',
        size: 'M',
        color: 'مشکی',
        quantity: 2,
      },
      'products/prod_1': {
        name: 'لگ تست',
        code: 'LG-1',
        price: 100_000,
        active: true,
        stock: 5,
        variants: [{ variantId: 'var_m', size: 'M', color: 'مشکی', sku: 'LG1-BLK-M', stock: 5, active: true }],
        createdAt: ts,
        updatedAt: ts,
      },
      'products/prod_1/variants/var_m': {
        productId: 'prod_1',
        variantId: 'var_m',
        size: 'M',
        color: 'مشکی',
        sku: 'LG1-BLK-M',
        stock: 5,
        active: true,
        updatedAt: ts,
      },
      'discountCodes/SAVE10': {
        code: 'SAVE10',
        percent: 10,
        minTotal: 0,
        active: true,
        usageLimit: 1,
        usageCount: 0,
        createdAt: ts,
        updatedAt: ts,
      },
      [`orderTrackers/${trackKey}`]: {
        trackKey,
        orderId: 'ord_1',
        orderCode: 'NS-1001',
        status: 'awaiting_admin_confirmation',
        paymentStatus: 'unpaid',
        shippingMethod: 'post',
        subtotal: 200_000,
        total: 180_000,
        reservationExpiresAt: ts,
        stockReleased: false,
        createdAt: ts,
        updatedAt: ts,
      },
    });

    const approveRes = await orderTx.approveOrderRequestTx('ord_1', {
      database: {},
      docFn: fake1.docFn,
      runTransactionFn: fake1.runTransactionFn,
      serverTimestampFn: fake1.serverTimestampFn,
      timestampFromDateFn: fake1.timestampFromDateFn,
      authGuardFn: async () => ({ uid: 'admin_1' }),
    });
    assert.equal(approveRes.ok, true);
    assert.equal(fake1.store.get('products/prod_1/variants/var_m')?.stock, 3);
    assert.equal(fake1.store.get('products/prod_1')?.stock, 3);
    assert.equal(fake1.store.get('discountCodes/SAVE10')?.usageCount, 1);
    assert.equal(fake1.store.get('discountCodes/SAVE10')?.lastOrderId, 'ord_1');
    assert.equal(fake1.store.get('orders/ord_1')?.stockReserved, true);
    assert.equal(fake1.store.get(`orderTrackers/${trackKey}`)?.status, 'awaiting_payment');

    // Double-approve protection
    await assert.rejects(
      () =>
        orderTx.approveOrderRequestTx('ord_1', {
          database: {},
          docFn: fake1.docFn,
          runTransactionFn: fake1.runTransactionFn,
          serverTimestampFn: fake1.serverTimestampFn,
          timestampFromDateFn: fake1.timestampFromDateFn,
          authGuardFn: async () => ({ uid: 'admin_1' }),
        }),
      /قبلاً تأیید شده/
    );

    // 3) Exhausted discount code blocks approval without touching stock
    const fake2 = makeFakeFirestore({
      'orders/ord_2': {
        orderCode: 'NS-1002',
        clientRef: 'client_ref_234567',
        customerUid: 'guest_abc234',
        trackKey: 'b'.repeat(64),
        itemIds: ['item_2'],
        customerName: 'مشتری دوم',
        phone: '09155834118',
        address: 'تهران، خیابان ولیعصر، پلاک ۲',
        status: 'awaiting_admin_confirmation',
        paymentStatus: 'unpaid',
        shippingMethod: 'tipax',
        discountCode: 'ONCE',
        subtotal: 100_000,
        total: 90_000,
        stockReserved: false,
        stockReleased: false,
        reservationMinutes: 60,
        reservationExpiresAt: ts,
        createdAt: ts,
        updatedAt: ts,
      },
      'orderItems/item_2': { orderId: 'ord_2', productId: 'prod_2', variantId: 'var_s', productName: 'تاپ تست', size: 'S', color: '', quantity: 1 },
      'products/prod_2': { name: 'تاپ تست', code: 'TP-2', price: 100_000, active: true, stock: 4, variants: [{ variantId: 'var_s', size: 'S', color: '', sku: 'TP2-S', stock: 4, active: true }], createdAt: ts, updatedAt: ts },
      'products/prod_2/variants/var_s': { productId: 'prod_2', variantId: 'var_s', size: 'S', color: '', sku: 'TP2-S', stock: 4, active: true, updatedAt: ts },
      'discountCodes/ONCE': { code: 'ONCE', percent: 10, minTotal: 0, active: true, usageLimit: 1, usageCount: 1, createdAt: ts, updatedAt: ts },
    });

    await assert.rejects(
      () =>
        orderTx.approveOrderRequestTx('ord_2', {
          database: {},
          docFn: fake2.docFn,
          runTransactionFn: fake2.runTransactionFn,
          serverTimestampFn: fake2.serverTimestampFn,
          timestampFromDateFn: fake2.timestampFromDateFn,
          authGuardFn: async () => ({ uid: 'admin_1' }),
        }),
      /ظرفیت استفاده از کد تخفیف/
    );
    assert.equal(fake2.store.get('products/prod_2/variants/var_s')?.stock, 4);
    assert.equal(fake2.store.get('orders/ord_2')?.stockReserved, false);

    // 4) State machine + rules payload checker
    assert.equal(orderTx.canTransitionOrderStatus('awaiting_payment', 'handed_to_carrier', 'unpaid').ok, false);
    assert.equal(orderTx.canTransitionOrderStatus('awaiting_payment', 'ready_for_shipping', 'pending_verification').ok, false);
    assert.equal(orderTx.canTransitionOrderStatus('awaiting_payment', 'delivered', 'unpaid').ok, false);
    assert.equal(orderTx.canTransitionOrderStatus('paid', 'handed_to_carrier', 'paid').ok, true);
    assert.equal(orderTx.canTransitionOrderStatus('delivered', 'cancelled', 'paid').ok, false);

    const ruleFailures = orderTx.validateApproveWritesAgainstRules([
      {
        kind: 'discount',
        writeName: 'discountCodes/BAD',
        path: 'discountCodes/BAD',
        before: {
          code: 'BAD',
          percent: 10,
          minTotal: 0,
          active: true,
          usageLimit: 5,
          usageCount: 0,
          createdAt: ts,
          updatedAt: ts,
        },
        patch: { usageCount: 1, lastOrderId: 'ord_x', evilField: true },
      },
    ]);
    assert.equal(ruleFailures.length, 1);
    assert.ok(ruleFailures[0].issues.includes('extra:evilField'));

    // 5) Invalid rejection transition guard
    const fake3 = makeFakeFirestore({
      'orders/ord_r': {
        orderCode: 'NS-1003',
        status: 'awaiting_payment',
        paymentStatus: 'unpaid',
        stockReserved: true,
        stockReleased: false,
        itemIds: ['item_r'],
        trackKey: '',
        createdAt: ts,
        updatedAt: ts,
      },
    });
    await assert.rejects(
      () =>
        orderTx.rejectOrderRequestTx('ord_r', {
          reason: 'ناموجود',
          database: {},
          docFn: fake3.docFn,
          runTransactionFn: fake3.runTransactionFn,
          serverTimestampFn: fake3.serverTimestampFn,
          timestampFromDateFn: fake3.timestampFromDateFn,
          authGuardFn: async () => ({ uid: 'admin_1' }),
        }),
      /مجاز نیست/
    );
  } finally {
    cleanup();
  }
});

test('product delete: soft-deletes referenced products and preserves shared media', async () => {
  const deletedMedia: string[] = [];
  const patchedPaths: string[] = [];

  const referencedResult = await executeDeleteProduct(
    {
      databaseId: 'ai-studio-novasportstore-225c8eaf-d315-4482-a89c-406c252ccefb',
      firestoreRestGet: async (p) =>
        p === 'products/prod_ref'
          ? { status: 200, data: { name: 'A', active: true, imageAssets: [{ publicId: 'img_1', url: 'https://cdn/1.jpg' }] } }
          : { status: 404, data: null },
      firestoreRestQuery: async (col) =>
        col === 'orderItems'
          ? { ok: true, status: 200, docs: [{ id: 'oi_1', productId: 'prod_ref' }] }
          : { ok: true, status: 200, docs: [] },
      firestoreRestListDocs: async () => ({ ok: true, status: 200, docs: [] }),
      firestoreRestPatch: async (p) => {
        patchedPaths.push(p);
        return { ok: true, status: 200 };
      },
      firestoreRestDelete: async () => ({ ok: true, status: 200 }),
      isValidMediaPublicId: () => true,
      deleteMediaAsset: async (pid) => {
        deletedMedia.push(pid);
        return { ok: true, provider: 'cloudinary' };
      },
    },
    { productId: 'prod_ref', adminToken: 'tok', traceId: 't1' }
  );
  assert.equal(referencedResult.body.ok, true);
  assert.equal(referencedResult.body.mode, 'soft_deleted');
  assert.equal(deletedMedia.length, 0);
  assert.ok(patchedPaths.includes('products/prod_ref'));

  const unrefResult = await executeDeleteProduct(
    {
      databaseId: 'ai-studio-novasportstore-225c8eaf-d315-4482-a89c-406c252ccefb',
      firestoreRestGet: async () => ({
        status: 200,
        data: {
          name: 'B',
          active: true,
          imageAssets: [
            { publicId: 'shared_img', url: 'https://cdn/shared.jpg' },
            { publicId: 'unique_img', url: 'https://cdn/unique.jpg' },
          ],
        },
      }),
      firestoreRestQuery: async () => ({ ok: true, status: 200, docs: [] }),
      firestoreRestListDocs: async () => ({
        ok: true,
        status: 200,
        docs: [
          {
            id: 'other_prod',
            imageAssets: [{ publicId: 'shared_img', url: 'https://cdn/shared.jpg' }],
          },
        ],
      }),
      firestoreRestPatch: async () => ({ ok: true, status: 200 }),
      firestoreRestDelete: async () => ({ ok: true, status: 200 }),
      isValidMediaPublicId: () => true,
      deleteMediaAsset: async (pid) => {
        deletedMedia.push(pid);
        return { ok: true, provider: 'cloudinary' };
      },
    },
    { productId: 'prod_unref', adminToken: 'tok', traceId: 't2' }
  );
  assert.equal(unrefResult.body.ok, true);
  assert.equal(unrefResult.body.mode, 'hard_deleted');
  assert.deepEqual(deletedMedia, ['unique_img']);
});

test('admin policy: blocks self-deactivation and last active admin deactivation', () => {
  const admins = [
    { uid: 'u1', active: true, role: 'admin' },
    { uid: 'u2', active: true, role: 'admin' },
  ];
  assert.equal(evaluateAdminDeactivationPolicy({ callerUid: 'u1', targetUid: 'u1', admins }).ok, false);
  assert.equal(
    evaluateAdminDeactivationPolicy({
      callerUid: 'u1',
      targetUid: 'u2',
      admins: [{ uid: 'u2', active: true, role: 'admin' }],
    }).ok,
    false
  );
  assert.equal(evaluateAdminDeactivationPolicy({ callerUid: 'u1', targetUid: 'u2', admins }).ok, true);
});

test('static security invariants: firestore.rules & server.ts guards', () => {
  const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  assert.match(rules, /match \/admins\/\{uid\}[\s\S]*?allow create, update, delete: if false;/);
  assert.match(rules, /match \/orderTrackers\/\{trackKey\}[\s\S]*?allow list: if false;/);
  assert.match(rules, /paymentBankCreditVerified[\s\S]*?incoming\(\)\.paymentBankCreditVerified == true/);
  assert.doesNotMatch(rules, /allow\s+(read|write)\s*:\s*if\s+true\s*;/);

  const server = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.match(server, /app\.post\('\/api\/media\/delete', requireCsrfProtection, requireAdminSession/);
  assert.match(server, /media_ref_check_unavailable/);
  assert.match(server, /invalid_product_price/);
  assert.match(server, /timingSafeCompareStrings\(providedSecret, expectedSecret\)/);
  assert.doesNotMatch(server, /Access-Control-Allow-Origin['"]?\s*[:=,]\s*['"]?\*/);
});

test('telegram: tgGetChatMember reads result.status from tgCall properly', async () => {
  const originalFetch = globalThis.fetch;
  try {
    let nextBody: Record<string, unknown> = {};
    let nextStatus = 200;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(nextBody), {
        status: nextStatus,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    nextBody = { ok: true, result: { status: 'administrator' } };
    const admin = await tgGetChatMember('tok', '-100123', '42');
    assert.deepEqual(admin, { ok: true, status: 'administrator', isAdmin: true });

    nextBody = { ok: true, result: { status: 'creator' } };
    const creator = await tgGetChatMember('tok', '-100123', '42');
    assert.deepEqual(creator, { ok: true, status: 'creator', isAdmin: true });

    nextBody = { ok: true, result: { status: 'member' } };
    const member = await tgGetChatMember('tok', '-100123', '42');
    assert.deepEqual(member, { ok: true, status: 'member', isAdmin: false });

    nextStatus = 400;
    nextBody = { ok: false, description: 'Bad Request: user not found' };
    const errRes = await tgGetChatMember('tok', '-100123', '99');
    assert.equal(errRes.ok, false);
    assert.equal(errRes.error, 'Bad Request: user not found');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('phase 3 release & enamad readiness: SEO dedup, HSTS, rules fields, zero fake badge', () => {
  const server = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.match(server, /twitter:\(\?:card\|title\|description\|image\)/);
  assert.match(server, /Strict-Transport-Security/);
  assert.match(server, /app\.get\('\/robots\.txt'/);
  assert.match(server, /app\.get\('\/sitemap\.xml'/);
  assert.doesNotMatch(server, /'@type': 'Store'/);

  const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.match(rules, /'postalCode',\s*'phone',\s*'landlinePhone',\s*'supportEmail'/);
  assert.match(rules, /data\.postalCode\.matches\('\^\[0-9\]\{10\}\$'\)/);
  assert.match(rules, /data\.supportEmail\.matches/);

  const settingsSrc = fs.readFileSync(path.resolve('src/services/settings.js'), 'utf8');
  assert.match(settingsSrc, /postal_code:\s*''/);
  assert.match(settingsSrc, /landline_phone:\s*''/);
  assert.match(settingsSrc, /support_email:\s*''/);

  // No fake or static Enamad badge / script anywhere in client code
  const indexHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');
  assert.doesNotMatch(indexHtml, /trustseal\.enamad\.ir/i);
  const footer = fs.readFileSync(path.resolve('src/components/Footer.jsx'), 'utf8');
  assert.doesNotMatch(footer, /trustseal\.enamad\.ir|enamad\.ir/i);
});

test('final blocker checks: server-only admin credentials isolated and storeSettings schema matches rules', () => {
  const srcFiles: string[] = [];
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.(js|jsx|ts|tsx)$/.test(ent.name)) srcFiles.push(full);
    }
  };
  walk('src');
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.ok(!content.includes('ADMIN_FIREBASE_EMAIL'), `${file} must not reference ADMIN_FIREBASE_EMAIL`);
    assert.ok(!content.includes('ADMIN_FIREBASE_PASSWORD'), `${file} must not reference ADMIN_FIREBASE_PASSWORD`);
    assert.ok(!/process\.env\.TELEGRAM_BOT_TOKEN|import\.meta\.env\.[A-Z_]*TELEGRAM_BOT_TOKEN/.test(content), `${file} must not read TELEGRAM_BOT_TOKEN`);
    assert.ok(!/process\.env\.TELEGRAM_WEBHOOK_SECRET|import\.meta\.env\.[A-Z_]*TELEGRAM_WEBHOOK_SECRET/.test(content), `${file} must not read TELEGRAM_WEBHOOK_SECRET`);
  }

  const rulesSrc = fs.readFileSync('firestore.rules', 'utf8');
  const settingsSrc = fs.readFileSync('src/services/settings.js', 'utf8');
  const expectedKeys = [
    'storeName', 'address', 'postalCode', 'phone', 'landlinePhone', 'supportEmail',
    'instagramId', 'instagramUrl', 'telegramChannelUrl',
    'hours', 'closedDay', 'onlineNote', 'postCost', 'tipaxCost',
    'freeShippingThreshold', 'reservationMinutes', 'shippingNote', 'paymentNote',
    'returnPolicy', 'supportNote', 'heroImage', 'heroImagePublicId', 'updatedAt',
  ];
  for (const key of expectedKeys) {
    assert.ok(rulesSrc.includes(`'${key}'`), `firestore.rules missing storeSettings key ${key}`);
    assert.ok(settingsSrc.includes(key), `settings.js missing storeSettings key ${key}`);
  }
  const checklistSrc = fs.readFileSync('src/components/admin/StoreSettingsManager.jsx', 'utf8');
  assert.ok(checklistSrc.includes('چک‌لیست اطلاعات ضروری پیش از لانچ عمومی'));
});

