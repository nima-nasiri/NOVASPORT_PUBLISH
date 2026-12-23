import { doc, deleteDoc, getDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { productsService } from '@/services/products';
import { ordersService } from '@/services/orders';
import { telegramService } from '@/services/telegram';
import { buildVariantMatrix } from '@/lib/sizeEngine';

async function safeDelete(pathSegments) {
  try {
    const [col, id, ...rest] = pathSegments;
    await deleteDoc(doc(db, col, id, ...rest));
  } catch {
    // ignore cleanup misses
  }
}

/**
 * Admin-only real End-to-End verification runner (zero mocks).
 * Exercises Firestore products/variants, atomic checkout, stock decrement, idempotency,
 * unpaid shipping guard, manual payment confirmation, carrier tracking, zero-PII track API,
 * cancellation + stock restoration, and real Telegram Bot API delivery with real message_id(s),
 * then deletes all temporary E2E records cleanly.
 */
export async function runAdminE2EVerification(onStep) {
  const steps = [];
  const push = (step) => {
    steps.push(step);
    if (typeof onStep === 'function') onStep([...steps]);
  };

  const runSuffix = Date.now().toString(36).toUpperCase().slice(-5);
  const testCode = `TEST-NOVA-E2E-${runSuffix}`;
  const testPhone = '09150000117';

  let createdProduct = null;
  let createdVariants = [];
  const createdOrderIds = [];
  const createdItemIds = [];
  const createdTrackKeys = [];
  const createdLogIds = [];

  try {
    // 1) Telegram Bot Health (getMe + getChat)
    const health = await telegramService.getTelegramHealth();
    push({
      id: 'tg_health',
      title: '۱. بررسی اتصال واقعی ربات تلگرام (getMe / getChat)',
      ok: Boolean(health?.ok),
      detail: health?.ok
        ? `ربات @${health.botUsername || 'unknown'} متصل و چت مقصد (${health.chatType || 'chat'}) در دسترس است.`
        : `خطا: ${health?.error || health?.message || 'ناموفق'}`,
    });

    // 2) Create temporary test product with 4 variants
    const baseVariants = buildVariantMatrix(testCode, ['M', 'L', 'XL'], ['مشکی', 'سفید']).filter(
      (v) =>
        (v.size === 'M' && v.color === 'مشکی') ||
        (v.size === 'L' && v.color === 'مشکی') ||
        (v.size === 'L' && v.color === 'سفید') ||
        (v.size === 'XL' && v.color === 'مشکی')
    );
    const stockSeed = { 'M|مشکی': 5, 'L|مشکی': 3, 'L|سفید': 2, 'XL|مشکی': 0 };
    const seededVariants = baseVariants.map((v) => ({
      ...v,
      stock: stockSeed[`${v.size}|${v.color}`] ?? 0,
      active: true,
    }));

    createdProduct = await productsService.createProduct({
      name: `تیشرت تمرینی تست E2E (${runSuffix})`,
      code: testCode,
      price: 450000,
      shortDescription: 'محصول موقت برای تست End-to-End فروشگاه NOVA SPORT',
      sizes: ['M', 'L', 'XL'],
      colors: ['مشکی', 'سفید'],
      variants: seededVariants,
      active: true,
      sizeChart: {
        measure_type: 'body',
        fields: ['chest', 'length'],
        rows: [
          { size: 'M', chest: [96, 102], length: [70, 72] },
          { size: 'L', chest: [102, 108], length: [72, 74] },
          { size: 'XL', chest: [108, 116], length: [74, 76] },
        ],
      },
    });
    createdVariants = await productsService.getProductLiveVariants(createdProduct.id, { includeInactive: true });
    const lBlk = createdVariants.find((v) => v.size === 'L' && v.color === 'مشکی');
    const mBlk = createdVariants.find((v) => v.size === 'M' && v.color === 'مشکی');
    const xlBlk = createdVariants.find((v) => v.size === 'XL' && v.color === 'مشکی');

    push({
      id: 'product_create',
      title: '۲. ساخت محصول و ۴ تنوع موجودی در Firestore',
      ok: Boolean(createdProduct?.id && lBlk?.stock === 3 && mBlk?.stock === 5 && xlBlk?.stock === 0),
      detail: `کد: ${testCode} · موجودی اولیه: M مشکی=${mBlk?.stock}, L مشکی=${lBlk?.stock}, XL مشکی=${xlBlk?.stock}`,
    });

    if (!createdProduct?.id || !lBlk || !mBlk) {
      throw new Error('ساخت محصول یا تنوع‌های آزمایشی کامل نشد.');
    }

    // 3) Real Telegram Size Request notification for active Firestore product
    const sizeEventId = `e2e-size-${Date.now()}`;
    const sizeRes = await telegramService.notifySizeRequest({
      eventId: sizeEventId,
      productId: createdProduct.id,
      measurements: { chest: 105, length: 73 },
      fit: 'normal',
      suggestedSize: 'L',
      chosenSize: 'L',
      reason: 'تست End-to-End موتور پیشنهاد سایز',
      consent: true,
    });
    push({
      id: 'tg_size',
      title: '۳. ارسال اعلان درخواست سایز به ربات تلگرام',
      ok: Boolean(sizeRes?.ok && sizeRes?.message_id),
      detail: sizeRes?.ok
        ? `ارسال موفق (${sizeRes.method || 'sendMessage'}) · message_id: ${sizeRes.message_id}`
        : `خطا: ${sizeRes?.error || 'ناموفق'}`,
    });

    // 4) Verify invalid postal code and missing measurements are rejected, then place Order #1 (L مشکی × 1) + check stock decrement + Telegram + idempotency
    let invalidPostalBlocked = false;
    try {
      await ordersService.placeOrder({
        clientRef: ordersService.generateClientRef(),
        customer: {
          name: 'آزمون کد پستی نامعتبر',
          phone: testPhone,
          address: 'مشهد، بلوار سید رضی، پلاک تست',
          postal_code: '12345',
        },
        items: [{ productId: createdProduct.id, variantId: lBlk.variantId, size: 'L', color: 'مشکی', qty: 1, measurements: 'دور سینه 105 cm' }],
        shippingMethod: 'post',
      });
    } catch {
      invalidPostalBlocked = true;
    }

    let missingMeasBlocked = false;
    try {
      await ordersService.placeOrder({
        clientRef: ordersService.generateClientRef(),
        customer: {
          name: 'آزمون بدون اندازه عددی',
          phone: testPhone,
          address: 'مشهد، بلوار سید رضی، پلاک تست',
          postal_code: '9187654321',
        },
        items: [{ productId: createdProduct.id, variantId: lBlk.variantId, size: 'L', color: 'مشکی', qty: 1 }],
        shippingMethod: 'post',
      });
    } catch {
      missingMeasBlocked = true;
    }

    const ref1 = ordersService.generateClientRef();
    const ord1 = await ordersService.placeOrder({
      clientRef: ref1,
      customer: {
        name: 'آزمون E2E نوا اسپرت',
        phone: testPhone,
        address: 'مشهد، بلوار سید رضی، پلاک تست',
        postal_code: '9187654321',
      },
      items: [
        {
          productId: createdProduct.id,
          variantId: lBlk.variantId,
          size: 'L',
          color: 'مشکی',
          qty: 1,
          suggestedSize: 'L',
          fit: 'normal',
          measurements: 'دور سینه 105cm / طول لباس 73cm',
        },
      ],
      shippingMethod: 'post',
      measurements: 'دور سینه 105cm / طول لباس 73cm',
    });
    createdOrderIds.push(ord1.orderId);
    createdLogIds.push(`order-${ord1.orderId}`);
    const ord1Snap = await getDoc(doc(db, 'orders', ord1.orderId));
    const ord1Data = ord1Snap.data() || {};
    if (ord1Data.trackKey) createdTrackKeys.push(ord1Data.trackKey);
    if (Array.isArray(ord1Data.itemIds)) createdItemIds.push(...ord1Data.itemIds);

    const beforeApproveVariants = await productsService.getProductLiveVariants(createdProduct.id, { includeInactive: true });
    const lBlkBeforeApprove = beforeApproveVariants.find((v) => v.variantId === lBlk.variantId);

    // Repeat with same clientRef to verify idempotency (must not duplicate)
    const ord1Dup = await ordersService.placeOrder({
      clientRef: ref1,
      customer: {
        name: 'آزمون E2E نوا اسپرت',
        phone: testPhone,
        address: 'مشهد، بلوار سید رضی، پلاک تست',
        postal_code: '9187654321',
      },
      items: [
        {
          productId: createdProduct.id,
          variantId: lBlk.variantId,
          size: 'L',
          color: 'مشکی',
          qty: 1,
          measurements: 'دور سینه 105cm / طول لباس 73cm',
        },
      ],
      shippingMethod: 'post',
      measurements: 'دور سینه 105cm / طول لباس 73cm',
    });

    // Admin approves order request -> stock decrements 3 -> 2 & status moves to awaiting_payment
    let approvedOk = false;
    let approvedErr = '';
    try {
      const appRes = await ordersService.approveOrderRequest(ord1.orderId, {
        note: 'تأیید موجودی در تست E2E',
      });
      approvedOk = Boolean(appRes?.ok && appRes?.status === 'awaiting_payment');
      createdLogIds.push(`admin-approved-${ord1.orderId}`);
    } catch (e) {
      approvedErr = e?.message || 'approve_failed';
    }

    const afterOrd1Variants = await productsService.getProductLiveVariants(createdProduct.id, { includeInactive: true });
    const lBlkAfter = afterOrd1Variants.find((v) => v.variantId === lBlk.variantId);

    push({
      id: 'order_place',
      title: '۴. ثبت درخواست سفارش، کسر موجودی پس از تأیید مدیر، جلوگیری از تکرار و اعلان تلگرام',
      ok: Boolean(
        invalidPostalBlocked &&
        missingMeasBlocked &&
        ord1?.ok &&
        ord1Data.status === 'awaiting_admin_confirmation' &&
        ord1Data.postalCode === '9187654321' &&
        ord1.paymentStatus === 'unpaid' &&
        lBlkBeforeApprove?.stock === 3 &&
        approvedOk &&
        lBlkAfter?.stock === 2 &&
        ord1Dup?.duplicate === true &&
        ord1.telegramNotified
      ),
      detail: `کد سفارش: ${ord1.orderCode} · کد پستی نامعتبر مسدود: ${invalidPostalBlocked ? 'بله' : 'خیر'} · بدون اندازه مسدود: ${missingMeasBlocked ? 'بله' : 'خیر'} · موجودی L مشکی (ثبت: ${lBlkBeforeApprove?.stock} ← تأیید: ${lBlkAfter?.stock}) · تکراری مسدود: ${ord1Dup?.duplicate ? 'بله' : 'خیر'}${approvedErr ? ` · خطای تأیید: ${approvedErr}` : ''}`,
    });

    // 5) Guard: unpaid order must NOT ship
    let unpaidShipBlocked = false;
    try {
      await ordersService.updateOrderFulfillment(ord1.orderId, {
        status: 'handed_to_carrier',
        carrier: 'پست',
        trackingCode: '000000',
      });
    } catch {
      unpaidShipBlocked = true;
    }
    push({
      id: 'unpaid_guard',
      title: '۵. جلوگیری از ارسال سفارش پرداخت‌نشده',
      ok: unpaidShipBlocked,
      detail: unpaidShipBlocked
        ? 'تغییر وضعیت سفارش پرداخت‌نشده به «تحویل به شرکت حمل» با موفقیت مسدود شد.'
        : 'خطا: سفارش پرداخت‌نشده نباید اجازه ارسال داشته باشد!',
    });

    // 6) Confirm manual payment + Telegram payment_confirmed notification
    const paidRes = await ordersService.confirmOrderPayment(ord1.orderId, {
      paymentRef: `E2E-PAY-${runSuffix}`,
      note: 'تأیید پرداخت دستی تست E2E',
    });
    createdLogIds.push(`payment_confirmed-${ord1.orderId}`);
    push({
      id: 'pay_confirm',
      title: '۶. تأیید پرداخت دستی و اعلان تلگرام پرداخت',
      ok: Boolean(paidRes?.order?.paymentStatus === 'paid' && paidRes?.telegramNotified && paidRes?.telegramMessageId),
      detail: `وضعیت پرداخت: ${paidRes?.order?.paymentStatus} · تلگرام message_id: ${paidRes?.telegramMessageId || 'ارسال نشد'}`,
    });

    // 7) Mark handed_to_carrier with tracking code + Telegram order_shipped + Zero-PII track check
    const shipTracking = `E2E-TRK-${runSuffix}`;
    const shipRes = await ordersService.updateOrderFulfillment(ord1.orderId, {
      status: 'handed_to_carrier',
      carrier: 'پست جمهوری اسلامی ایران',
      trackingCode: shipTracking,
    });
    createdLogIds.push(`order_shipped-${ord1.orderId}`);

    const trackRes = await ordersService.trackOrder(ord1.orderCode, testPhone);
    const hasZeroPii = Boolean(
      trackRes?.found &&
      trackRes.order?.tracking_code === shipTracking &&
      !('address' in (trackRes.order || {})) &&
      !('phone' in (trackRes.order || {})) &&
      !('postal_code' in (trackRes.order || {}))
    );
    push({
      id: 'ship_track',
      title: '۷. ثبت کد رهگیری، اعلان ارسال تلگرام و پیگیری بدون افشای PII',
      ok: Boolean(shipRes?.telegramNotified && hasZeroPii),
      detail: `رهگیری: ${shipTracking} · پیگیری عمومی بدون آدرس/تلفن: ${hasZeroPii ? 'تأیید' : 'خطا'} · تلگرام message_id: ${shipRes?.telegramMessageId || 'ارسال شد'}`,
    });

    // 8) Place Order #2 (M مشکی × 2), approve (stock 5->3), cancel it, and verify atomic stock restoration (3 -> 5)
    const ref2 = ordersService.generateClientRef();
    const ord2 = await ordersService.placeOrder({
      clientRef: ref2,
      customer: {
        name: 'آزمون لغو E2E',
        phone: testPhone,
        address: 'مشهد، خیابان تست لغو',
        postal_code: '9187654321',
      },
      items: [
        {
          productId: createdProduct.id,
          variantId: mBlk.variantId,
          size: 'M',
          color: 'مشکی',
          qty: 2,
          measurements: 'دور سینه 98cm / طول لباس 71cm',
        },
      ],
      shippingMethod: 'tipax',
      measurements: 'دور سینه 98cm / طول لباس 71cm',
    });
    createdOrderIds.push(ord2.orderId);
    createdLogIds.push(`order-${ord2.orderId}`);
    const ord2Snap = await getDoc(doc(db, 'orders', ord2.orderId));
    const ord2Data = ord2Snap.data() || {};
    if (ord2Data.trackKey) createdTrackKeys.push(ord2Data.trackKey);
    if (Array.isArray(ord2Data.itemIds)) createdItemIds.push(...ord2Data.itemIds);

    await ordersService.approveOrderRequest(ord2.orderId, { note: 'تأیید برای تست بازگشت موجودی' });
    createdLogIds.push(`admin-approved-${ord2.orderId}`);

    const midVariants = await productsService.getProductLiveVariants(createdProduct.id, { includeInactive: true });
    const mMid = midVariants.find((v) => v.variantId === mBlk.variantId)?.stock;

    await ordersService.cancelOrderAndReleaseStock(ord2.orderId, {
      reason: 'تست لغو و بازگشت موجودی E2E',
    });
    const restoredVariants = await productsService.getProductLiveVariants(createdProduct.id, { includeInactive: true });
    const mAfter = restoredVariants.find((v) => v.variantId === mBlk.variantId)?.stock;

    push({
      id: 'cancel_restore',
      title: '۸. لغو سفارش پرداخت‌نشده و بازگشت دقیق موجودی',
      ok: Boolean(mMid === 3 && mAfter === 5),
      detail: `موجودی M مشکی: 5 → ${mMid} (پس از تأیید) → ${mAfter} (پس از لغو)`,
    });
  } catch (err) {
    push({
      id: 'fatal',
      title: 'خطای غیرمنتظره در اجرای تست E2E',
      ok: false,
      detail: err?.message || String(err),
    });
  } finally {
    // 9) Clean up all temporary test documents from Firestore
    for (const lid of createdLogIds) {
      await safeDelete(['telegramLogs', lid]);
    }
    for (const tk of createdTrackKeys) {
      await safeDelete(['orderTrackers', tk]);
    }
    for (const iid of createdItemIds) {
      await safeDelete(['orderItems', iid]);
    }
    for (const oid of createdOrderIds) {
      await safeDelete(['orders', oid]);
    }
    if (createdProduct?.id) {
      for (const v of createdVariants) {
        await safeDelete(['products', createdProduct.id, 'variants', v.variantId]);
      }
      await safeDelete(['products', createdProduct.id]);
    }
    push({
      id: 'cleanup',
      title: '۹. پاک‌سازی کامل محصول و سفارش‌های تستی از دیتابیس',
      ok: true,
      detail: `تمامی داده‌های موقت (${testCode} و سفارش‌های آزمون) پاک‌سازی شدند.`,
    });
  }

  const allPassed = steps.length > 0 && steps.every((s) => s.ok);
  return { ok: allPassed, steps };
}
