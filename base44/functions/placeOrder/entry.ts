import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { secrets, waitUntil } from 'base44:runtime';
import { buildCaption, sendTelegram } from '../../shared/telegram.ts';

// ثبت سفارش سمت سرور: قیمت‌ها از دیتابیس، کنترل و کسر موجودی، تخفیف، هزینه ارسال
const MAX_ITEMS = 20;

function genCode() {
  return 'NS-' + crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
}

function parseChart(raw) {
  try {
    const d = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return d && Array.isArray(d.rows) && d.rows.length ? d : null;
  } catch {
    return null;
  }
}

function normalizePhone(v) {
  return String(v || '').replace(/[^\d+]/g, '');
}

// موجودی هر سایز: اگر مدیریت سایزی فعال باشد یا برای سایزی عدد ثبت شده باشد، ملاک همان است
function isPerSizeMode(product, chart) {
  if (product.size_stock_enabled) return true;
  return !!chart && chart.rows.some((r) => Number(r.stock) > 0);
}

async function reserveStock(base44, productId, sizeQty) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const p = await base44.asServiceRole.entities.Product.get(productId).catch(() => null);
    if (!p) return { ok: false, error: 'product_not_found' };

    const chart = parseChart(p.size_chart);
    const perSize = isPerSizeMode(p, chart);

    if (perSize) {
      const rows = (chart?.rows || []).map((r) => ({ ...r }));
      for (const [size, qty] of Object.entries(sizeQty)) {
        const row = rows.find((r) => String(r.size) === String(size));
        if (!row) return { ok: false, error: 'size_not_available', size, name: p.name };
        if (Number(row.stock ?? 0) < qty) {
          return { ok: false, error: 'out_of_stock', size, name: p.name, available: Number(row.stock ?? 0) };
        }
      }
      const newRows = rows.map((r) => (sizeQty[r.size] ? { ...r, stock: Number(r.stock ?? 0) - sizeQty[r.size] } : r));
      const newRaw = JSON.stringify({ ...chart, rows: newRows });
      const res = await base44.asServiceRole.entities.Product.updateMany(
        { id: p.id, size_chart: p.size_chart || '' },
        { $set: { size_chart: newRaw } }
      );
      if (res?.updated === 1) return { ok: true, reserved: { productId: p.id, sizeQty, mode: 'size', prevChart: p.size_chart } };
    } else {
      const need = Object.values(sizeQty).reduce((a, b) => a + b, 0);
      const have = Number(p.stock ?? 0);
      if (have < need) return { ok: false, error: 'out_of_stock', name: p.name, available: have };
      const res = await base44.asServiceRole.entities.Product.updateMany(
        { id: p.id, stock: have },
        { $set: { stock: have - need } }
      );
      if (res?.updated === 1) return { ok: true, reserved: { productId: p.id, sizeQty, mode: 'total', prevStock: have } };
    }
    await new Promise((r) => setTimeout(r, 120 * (attempt + 1)));
  }
  return { ok: false, error: 'stock_conflict' };
}

async function releaseStock(base44, reserved) {
  if (!reserved) return;
  const p = await base44.asServiceRole.entities.Product.get(reserved.productId).catch(() => null);
  if (!p) return;
  if (reserved.mode === 'size') {
    const chart = parseChart(p.size_chart);
    if (!chart) return;
    const rows = chart.rows.map((r) =>
      reserved.sizeQty[r.size] ? { ...r, stock: Number(r.stock ?? 0) + reserved.sizeQty[r.size] } : r
    );
    await base44.asServiceRole.entities.Product.updateMany(
      { id: p.id, size_chart: p.size_chart || '' },
      { $set: { size_chart: JSON.stringify({ ...chart, rows }) } }
    ).catch(() => {});
  } else {
    const need = Object.values(reserved.sizeQty).reduce((a, b) => a + b, 0);
    const have = Number(p.stock ?? 0);
    await base44.asServiceRole.entities.Product.updateMany({ id: p.id, stock: have }, { $set: { stock: have + need } }).catch(() => {});
  }
}

function fail(status, error, extra = {}) {
  return Response.json({ ok: false, error, ...extra }, { status });
}

export default async function (req) {
  const base44 = createClientFromRequest(req);
  const reserved = [];

  try {
    const body = await req.json().catch(() => ({}));
    const {
      clientRef,
      customer = {},
      items = [],
      discount_code: discountCode = '',
      shipping_method: shippingMethod = 'post',
      notes = '',
      measurements = '',
    } = body;

    const name = String(customer.name || '').trim();
    const phone = normalizePhone(customer.phone);
    const address = String(customer.address || '').trim();
    const postalCode = String(customer.postal_code || '').trim();

    if (!name || !address) return fail(400, 'invalid_customer', { message: 'نام و آدرس گیرنده الزامی است.' });
    if (phone.replace(/\D/g, '').length < 10) return fail(400, 'invalid_phone', { message: 'شماره تماس معتبر نیست.' });
    if (!Array.isArray(items) || !items.length) return fail(400, 'empty_cart', { message: 'سبد خرید خالی است.' });
    if (items.length > MAX_ITEMS) return fail(400, 'too_many_items', { message: 'تعداد اقلام سفارش بیش از حد مجاز است.' });
    if (!['post', 'tipax'].includes(shippingMethod)) return fail(400, 'invalid_shipping_method');

    // جلوگیری از ثبت تکراری با یک درخواست
    if (clientRef) {
      const dup = await base44.asServiceRole.entities.Order.filter({ client_ref: clientRef }, { limit: 1 });
      const found = (dup?.items || dup || [])[0];
      if (found) {
        return Response.json({ ok: true, duplicate: true, order: { id: found.id, order_code: found.order_code, total: found.total } });
      }
    }

    const ids = [...new Set(items.map((i) => i.product_id).filter(Boolean))];
    if (!ids.length) return fail(400, 'invalid_items');
    const productsRes = await base44.asServiceRole.entities.Product.filter({ id: { $in: ids } }, { limit: 100 });
    const products = productsRes?.items || productsRes || [];
    const byId = Object.fromEntries(products.map((p) => [p.id, p]));

    // اقلام با قیمت و اطلاعات دیتابیس (نه ورودی کاربر)
    const lines = [];
    for (const raw of items) {
      const p = byId[raw.product_id];
      if (!p) return fail(409, 'product_unavailable', { message: 'یکی از محصولات سبد دیگر در دسترس نیست.' });
      if (p.active === false) return fail(409, 'product_inactive', { message: `«${p.name}» فعلاً غیرفعال است.` });
      const size = String(raw.size || '').trim();
      const qty = Math.max(1, Math.min(10, Number(raw.qty) || 1));
      if (!size) return fail(400, 'size_required', { message: `سایز «${p.name}» انتخاب نشده است.` });
      if (Array.isArray(p.sizes) && p.sizes.length && !p.sizes.includes(size)) {
        return fail(409, 'size_not_available', { message: `سایز ${size} برای «${p.name}» موجود نیست.`, size, name: p.name });
      }
      lines.push({
        product_id: p.id,
        name: p.name,
        code: p.code || '',
        size,
        color: String(raw.color || '').trim(),
        qty,
        price: Number(p.price) || 0,
        imageUrl: p.images?.[0] || '',
      });
    }

    const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);

    // تخفیف — اعتبارسنجی سمت سرور
    let discountAmount = 0;
    let appliedCode = '';
    if (discountCode) {
      const code = String(discountCode).trim().toUpperCase();
      const dRes = await base44.asServiceRole.entities.DiscountCode.filter({ code, active: true }, { limit: 1 });
      const d = (dRes?.items || dRes || [])[0];
      if (d) {
        const percent = Math.max(0, Math.min(100, Number(d.percent) || 0));
        const minTotal = Number(d.min_total) || 0;
        if (subtotal >= minTotal) {
          discountAmount = Math.round((subtotal * percent) / 100);
          appliedCode = code;
        }
      }
    }

    // هزینه ارسال از تنظیمات فروشگاه
    const sRes = await base44.asServiceRole.entities.StoreSettings.list({ limit: 1 });
    const settings = (sRes?.items || sRes || [])[0] || {};
    let shippingCost = Number(shippingMethod === 'tipax' ? settings.tipax_cost : settings.post_cost) || 0;
    const threshold = Number(settings.free_shipping_threshold) || 0;
    if (threshold > 0 && subtotal >= threshold) shippingCost = 0;

    const payable = Math.max(0, subtotal - discountAmount);
    const total = payable + shippingCost;

    // کسر موجودی — به ازای هر محصول یک‌بار
    const grouped = {};
    for (const l of lines) {
      grouped[l.product_id] = grouped[l.product_id] || {};
      grouped[l.product_id][l.size] = (grouped[l.product_id][l.size] || 0) + l.qty;
    }
    for (const [productId, sizeQty] of Object.entries(grouped)) {
      const r = await reserveStock(base44, productId, sizeQty);
      if (!r.ok) {
        for (const done of reserved) await releaseStock(base44, done);
        if (r.error === 'out_of_stock') {
          const msg = r.size
            ? `سایز ${r.size} از «${r.name}» موجود نیست.`
            : `«${r.name}» موجود نیست.`;
          return fail(409, 'out_of_stock', { message: msg, size: r.size, name: r.name, available: r.available });
        }
        if (r.error === 'size_not_available') {
          return fail(409, 'size_not_available', { message: `سایز ${r.size} برای «${r.name}» قابل سفارش نیست.` });
        }
        if (r.error === 'product_not_found') {
          return fail(409, 'product_unavailable', { message: 'یکی از محصولات سبد دیگر در دسترس نیست.' });
        }
        return fail(409, 'stock_conflict', { message: 'موجودی هم‌زمان تغییر کرد؛ لطفاً دوباره تلاش کنید.' });
      }
      reserved.push(r.reserved);
    }

    const code = genCode();
    const summary = lines.map((l) => `${l.code} | ${l.size}${l.color ? ' | ' + l.color : ''} × ${l.qty}`).join(' + ');

    const order = await base44.asServiceRole.entities.Order.create({
      order_code: code,
      client_ref: clientRef || '',
      customer_name: name,
      phone,
      address,
      postal_code: postalCode,
      status: 'new',
      payment_status: 'unpaid',
      shipping_method: shippingMethod,
      shipping_cost: shippingCost,
      subtotal,
      discount_code: appliedCode,
      discount_amount: discountAmount,
      total,
      items_summary: summary,
      measurements: String(measurements || ''),
      notes: [notes, appliedCode ? `کد تخفیف: ${appliedCode}` : ''].filter(Boolean).join(' — '),
    });

    await base44.asServiceRole.entities.OrderItem.bulkCreate(
      lines.map((l) => ({
        order_id: order.id,
        product_id: l.product_id,
        product_name: l.name,
        product_code: l.code,
        size: l.size,
        quantity: l.qty,
        price: l.price,
      }))
    );

    // اعلان تلگرام — خطای تلگرام هرگز سفارش را از بین نمی‌برد
    const token = secrets.get('TELEGRAM_BOT_TOKEN');
    const chatId = secrets.get('TELEGRAM_CHAT_ID');
    if (token && chatId) {
      const origin = req.headers.get('X-Base44-App-Url') || new URL(req.url).origin;
      const tgItems = lines.map((l) => ({
        name: l.name, code: l.code, size: l.size, color: l.color, qty: l.qty, price: l.price,
        url: l.product_id ? `${origin}/product/${l.product_id}` : '', imageUrl: l.imageUrl,
      }));
      const { caption, extra } = buildCaption({
        type: 'order',
        items: tgItems,
        customer: { name, phone, address, postal_code: postalCode },
        orderCode: code,
        orderId: order.id,
        total, subtotal, discountAmount,
        discountCode: appliedCode,
        shippingCost,
        shippingFree: shippingCost === 0 && threshold > 0 && subtotal >= threshold,
        shippingMethod,
        paymentStatus: 'unpaid',
        orderStatus: 'new',
      });
      waitUntil(
        (async () => {
          const sent = await sendTelegram({ token, chatId, caption, extra, imageUrl: tgItems[0]?.imageUrl });
          if (!sent.ok) {
            await base44.asServiceRole.entities.TelegramLog
              .create({ event_id: `order-${order.id}`, type: `error:${String(sent.error).slice(0, 180)}` })
              .catch(() => {});
          } else {
            await base44.asServiceRole.entities.TelegramLog
              .create({ event_id: `order-${order.id}`, type: 'order' })
              .catch(() => {});
          }
        })()
      );
    }

    return Response.json({
      ok: true,
      order: {
        id: order.id,
        order_code: code,
        subtotal,
        discount_amount: discountAmount,
        shipping_cost: shippingCost,
        total,
        shipping_method: shippingMethod,
        payment_status: 'unpaid',
      },
      items: lines.map((l) => ({ name: l.name, code: l.code, size: l.size, color: l.color, qty: l.qty })),
    });
  } catch (error) {
    for (const done of reserved) await releaseStock(base44, done).catch(() => {});
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}