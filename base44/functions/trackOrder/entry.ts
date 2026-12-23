import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';

// جست‌وجوی عمومی سفارش با کد سفارش + شماره تماس (کد به‌عنوان کلید دسترسی)
const digits = (v) => String(v || '').replace(/\D/g, '');

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const { code, phone } = await req.json().catch(() => ({}));
    if (!code || !phone) return Response.json({ error: 'code and phone are required' }, { status: 400 });

    const page = await base44.asServiceRole.entities.Order.filter(
      { order_code: String(code).trim().toUpperCase() },
      { limit: 5 }
    );
    const rows = page?.items || page || [];
    const wanted = digits(phone);
    const o = rows.find((r) => digits(r.phone) === wanted);
    if (!o) return Response.json({ found: false });

    return Response.json({
      found: true,
      order: {
        order_code: o.order_code,
        status: o.status,
        payment_status: o.payment_status || 'unpaid',
        items_summary: o.items_summary,
        subtotal: o.subtotal,
        discount_amount: o.discount_amount,
        shipping_cost: o.shipping_cost,
        shipping_method: o.shipping_method,
        carrier: o.carrier,
        tracking_code: o.tracking_code,
        handed_to_carrier_at: o.handed_to_carrier_at,
        total: o.total,
        created_date: o.created_date,
        customer_name: o.customer_name,
      },
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}