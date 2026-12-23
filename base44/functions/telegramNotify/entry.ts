import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { secrets } from 'base44:runtime';
import { buildCaption, sendTelegram } from '../../shared/telegram.ts';

const ALLOWED = ['size_request', 'order', 'test'];

export default async function (req) {
  try {
    const body = await req.json().catch(() => ({}));
    const {
      type = 'test', eventId, product = {}, items = [], total, subtotal, discountAmount,
      shippingCost, shippingMethod, paymentStatus, orderStatus,
      customer = {}, measurements, fit, suggestedSize, chosenSize, orderCode, orderId, consent, reason,
    } = body;

    if (!ALLOWED.includes(type)) return Response.json({ ok: false, error: 'invalid_type' }, { status: 400 });

    const hasItems = Array.isArray(items) && items.length > 0;
    if (type !== 'test' && !product?.code && !hasItems) {
      return Response.json({ ok: false, error: 'product_code_required' }, { status: 400 });
    }

    const base44 = createClientFromRequest(req);

    // پیام آزمایشی فقط توسط مدیر
    if (type === 'test') {
      const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
      if (!user || user.role !== 'admin') return Response.json({ ok: false, error: 'forbidden' }, { status: 403 });
    }

    const token = secrets.get('TELEGRAM_BOT_TOKEN');
    const chatId = secrets.get('TELEGRAM_CHAT_ID');
    if (!token || !chatId) return Response.json({ ok: false, error: 'telegram_secrets_missing' });

    // جلوگیری از ارسال تکراری برای یک رویداد
    if (eventId) {
      const page = await base44.asServiceRole.entities.TelegramLog.filter({ event_id: eventId }, { limit: 1 });
      const existing = page?.items || page || [];
      if (existing.length) return Response.json({ ok: true, duplicate: true });
      await base44.asServiceRole.entities.TelegramLog.create({ event_id: eventId, type });
    }

    const { caption, extra } = buildCaption({
      type, product, items, customer,
      measurements: consent ? measurements : undefined,
      fit: consent ? fit : undefined,
      suggestedSize, chosenSize, orderCode, orderId, total, subtotal,
      discountAmount, shippingCost, shippingMethod, paymentStatus, orderStatus, reason,
    });

    const imageUrl = product.imageUrl || items?.[0]?.imageUrl;
    const result = await sendTelegram({ token, chatId, caption, extra, imageUrl });

    if (!result.ok) {
      await base44.asServiceRole.entities.TelegramLog
        .create({ event_id: `fail-${eventId || Date.now()}`, type: `error:${result.error}`.slice(0, 200) })
        .catch(() => {});
      return Response.json({ ok: false, error: result.error });
    }

    return Response.json({ ok: true, method: result.method, notes: result.notes || '' });
  } catch (error) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}