// ماژول مشترک تلگرام NOVA SPORT — ساخت متن پیام و ارسال با تلاش مجدد
const API = 'https://api.telegram.org';

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const MEAS_LABELS = {
  waist: 'دور کمر', hip: 'دور باسن', inseam: 'قد داخل پا', chest: 'دور سینه',
  bust: 'دور سینه', underbust: 'دور زیر سینه', shoulder: 'عرض شانه', sleeve: 'طول آستین', length: 'طول لباس',
};
export const FIT_LABELS = { snug: 'جذب', normal: 'معمولی', loose: 'آزاد' };
export const STATUS_FA = {
  new: 'جدید', confirmed: 'تأییدشده', processing: 'در حال آماده‌سازی',
  handed_to_carrier: 'تحویل به شرکت حمل', shipping: 'در حال ارسال', delivered: 'تحویل‌شده', canceled: 'لغوشده',
};
export const PAYMENT_FA = { unpaid: 'در انتظار پرداخت', paid: 'پرداخت‌شده', failed: 'پرداخت ناموفق', refunded: 'بازپرداخت‌شده' };
export const SHIPPING_FA = { post: 'پست جمهوری اسلامی ایران', tipax: 'تیپاکس' };

export function fmtPrice(n) {
  return n != null && n !== '' ? Number(n).toLocaleString('en-US') + ' تومان' : '—';
}

/**
 * ساخت متن پیام. خروجی: { caption, extra }
 * پیام در بخش‌های منظم ساخته می‌شود: مشتری / اقلام / مبالغ / وضعیت.
 * اگر کل پیام در محدوده کپشن عکس جا شود، همه‌چیز در یک پیام ارسال می‌شود.
 */
export function buildCaption(p = {}) {
  const {
    type = 'order', product = {}, items = [], customer = {}, measurements, fit,
    suggestedSize, chosenSize, orderCode, orderId, total, subtotal, discountAmount,
    discountCode, shippingCost, shippingFree, shippingMethod, paymentStatus, orderStatus, reason,
  } = p;

  const time = new Date().toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' });
  const list = Array.isArray(items) && items.length ? items : (product.code ? [{ ...product, qty: product.qty || 1 }] : []);
  const out = [];

  if (type === 'order') out.push('🟥 <b>سفارش جدید — NOVA SPORT</b>');
  else if (type === 'size_request') out.push('🟦 <b>درخواست پیشنهاد سایز — NOVA SPORT</b>');
  else out.push('⚙️ <b>پیام آزمایشی NOVA SPORT</b>');

  if (orderCode) out.push(`🧾 کد سفارش: <b>${esc(orderCode)}</b>`);
  out.push('');

  // ۱) مشتری — شماره تماس همیشه برجسته
  if (customer.name || customer.phone || customer.address) {
    out.push('👤 <b>مشتری</b>');
    if (customer.name) out.push(`نام: ${esc(customer.name)}`);
    if (customer.phone) out.push(`شماره تماس: <b>${esc(customer.phone)}</b>`);
    if (customer.address) out.push(`آدرس: ${esc(customer.address)}`);
    if (customer.postal_code) out.push(`کد پستی: ${esc(customer.postal_code)}`);
    out.push('');
  }

  // ۲) اقلام — قیمت واحد × تعداد = جمع همان قلم
  if (list.length) {
    out.push(`🛍 <b>اقلام (${list.length} قلم)</b>`);
    list.forEach((it, i) => {
      const qty = Number(it.qty) || 1;
      const unit = Number(it.price) || 0;
      const meta = [`SKU ${esc(it.code || '—')}`, `سایز ${esc(it.size || chosenSize || '—')}`];
      if (it.color) meta.push(`رنگ ${esc(it.color)}`);
      out.push(`${i + 1}) <b>${esc(it.name || '—')}</b>`);
      out.push(`     ${meta.join(' · ')}`);
      out.push(`     ${qty} × ${fmtPrice(unit)} = <b>${fmtPrice(unit * qty)}</b>`);
    });
    out.push('');
  }

  // ۳) مبالغ — یک‌بار، با تفکیک روشن
  if (total != null || subtotal != null) {
    out.push('💰 <b>مبالغ</b>');
    if (subtotal != null) out.push(`جمع اقلام: ${fmtPrice(subtotal)}`);
    if (discountAmount) out.push(`تخفیف${discountCode ? ` (${esc(discountCode)})` : ''}: ${fmtPrice(discountAmount)} −`);
    if (shippingMethod) {
      const label = `هزینه ارسال (${esc(SHIPPING_FA[shippingMethod] || shippingMethod)})`;
      if (Number(shippingCost) > 0) out.push(`${label}: ${fmtPrice(shippingCost)}`);
      else if (shippingFree) out.push(`${label}: رایگان`);
      else out.push(`${label}: پس از تأیید فروشگاه`);
    }
    if (total != null) {
      const note = Number(shippingCost) > 0 || shippingFree ? '' : ' (بدون هزینه ارسال)';
      out.push(`<b>مبلغ نهایی: ${fmtPrice(total)}${note}</b>`);
    }
    out.push('');
  }

  // ۴) وضعیت
  if (shippingMethod) out.push(`🚚 روش ارسال: ${esc(SHIPPING_FA[shippingMethod] || shippingMethod)}`);
  if (paymentStatus) out.push(`💳 وضعیت پرداخت: ${esc(PAYMENT_FA[paymentStatus] || paymentStatus)}`);
  if (orderStatus) out.push(`📦 وضعیت ارسال: ${esc(STATUS_FA[orderStatus] || orderStatus)}`);
  if (shippingMethod || paymentStatus || orderStatus) out.push('');

  // ۵) درخواست سایز
  if (type === 'size_request') {
    if (measurements && Object.keys(measurements).length) {
      const m = Object.entries(measurements)
        .filter(([, v]) => v !== '' && v != null)
        .map(([k, v]) => `${MEAS_LABELS[k] || k}: ${v} cm`)
        .join(' | ');
      if (m) out.push(`📐 اندازه‌های بدن: ${esc(m)}`);
    }
    if (fit) out.push(`🎚 نوع پوشش: ${esc(FIT_LABELS[fit] || fit)}`);
    if (suggestedSize) out.push(`✅ سایز پیشنهادی موتور: <b>${esc(suggestedSize)}</b>`);
    if (chosenSize) out.push(`🛒 سایز انتخاب‌شده مشتری: ${esc(chosenSize)}`);
    if (reason) out.push(`📝 دلیل پیشنهاد: ${esc(reason)}`);
    out.push('');
  }

  // ۶) پانویس
  out.push(`🕒 ${esc(time)}`);
  if (orderId) out.push(`🆔 شناسه: ${esc(orderId)}`);

  const full = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const CAPTION_LIMIT = 950;

  // پیام کوتاه: همه‌چیز در یک پیام (عکس + متن کامل)
  if (full.length <= CAPTION_LIMIT) return { caption: full, extra: '' };

  // پیام بلند: عکس با کپشن کوتاه، سپس متن کامل در یک پیام جدا
  const short = [type === 'order' ? '🟥 سفارش جدید — NOVA SPORT' : '🟦 درخواست پیشنهاد سایز — NOVA SPORT'];
  if (orderCode) short.push(`🧾 ${esc(orderCode)}`);
  const extra = full.length > 3900 ? full.slice(0, 3900).split('\n').slice(0, -1).join('\n') : full;
  return { caption: short.join('\n'), extra };
}

async function tgCall(token, method, payload) {
  let lastErr = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${API}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) return { ok: true };
      lastErr = data?.description || `http_${res.status}`;
      if (res.status < 500 && res.status !== 429) return { ok: false, error: lastErr };
    } catch (e) {
      lastErr = e?.message || 'network_error';
    }
    await new Promise((r) => setTimeout(r, 700));
  }
  return { ok: false, error: lastErr };
}

/**
 * ارسال متن؛ اگر HTML رد شد، همان متن بدون تگ به‌صورت ساده دوباره ارسال می‌شود
 * تا هیچ سفارشی به‌خاطر خطای قالب از دست نرود.
 */
async function sendText(token, chatId, text) {
  const body = String(text).slice(0, 4000);
  const html = await tgCall(token, 'sendMessage', {
    chat_id: chatId, text: body, parse_mode: 'HTML', disable_web_page_preview: true,
  });
  if (html.ok) return html;

  const plain = body.replace(/<[^>]+>/g, '').slice(0, 4000);
  const res = await tgCall(token, 'sendMessage', { chat_id: chatId, text: plain, disable_web_page_preview: true });
  return res.ok ? { ok: true, plain: true } : { ok: false, error: html.error || res.error };
}

/**
 * ارسال پیام: اول با عکس، در صورت خطا متن کامل جایگزین می‌شود.
 */
export async function sendTelegram({ token, chatId, caption, extra, imageUrl }) {
  const notes = [];

  if (imageUrl) {
    const photo = await tgCall(token, 'sendPhoto', {
      chat_id: chatId, photo: imageUrl, caption: String(caption).slice(0, 1024), parse_mode: 'HTML',
    });
    if (photo.ok) {
      if (extra) {
        const details = await sendText(token, chatId, extra);
        if (!details.ok) notes.push(`details: ${details.error}`);
      }
      return { ok: true, method: 'sendPhoto', notes: notes.join(' | ') };
    }
    notes.push(`photo: ${photo.error}`);
  }

  const text = [caption, extra].filter(Boolean).join('\n\n');
  const msg = await sendText(token, chatId, text);
  if (msg.ok) return { ok: true, method: 'sendMessage', notes: notes.join(' | ') };

  return { ok: false, error: [notes.join(' | '), msg.error].filter(Boolean).join(' | ') || 'telegram_send_failed' };
}