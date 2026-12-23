import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';

// بررسی کد تخفیف — بدون افشای فهرست کدها؛ فقط کد واردشده بررسی می‌شود.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));
    const code = String(body.code || '').trim().toUpperCase();
    const total = Number(body.total) || 0;

    if (!code) return Response.json({ ok: false, message: 'کد تخفیف را وارد کنید.' }, { status: 400 });

    const { items } = await base44.asServiceRole.entities.DiscountCode.filter(
      { code, active: true },
      { limit: 1 }
    );
    const found = items && items[0];
    if (!found) return Response.json({ ok: false, message: 'این کد معتبر نیست.' });

    const minTotal = Number(found.min_total || 0);
    if (minTotal > total) {
      return Response.json({
        ok: false,
        message: `حداقل مبلغ سفارش برای این کد ${minTotal.toLocaleString('fa-IR')} تومان است.`,
      });
    }

    const percent = Math.max(0, Math.min(90, Number(found.percent) || 0));
    if (!percent) return Response.json({ ok: false, message: 'این کد درصد تخفیف معتبری ندارد.' });

    return Response.json({
      ok: true,
      code: found.code,
      percent,
      message: `${percent}٪ تخفیف اعمال شد.`,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}