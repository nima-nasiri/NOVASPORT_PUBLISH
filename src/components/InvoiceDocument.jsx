import {
  STATUS_LABELS,
  PAYMENT_LABELS,
  SHIPPING_LABELS,
  formatPrice,
  normalizeOrderStatus,
} from '@/lib/brand';

const FIT_FA = { snug: 'جذب', normal: 'معمولی', loose: 'آزاد' };

function formatInvoiceDate(value) {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return d.toLocaleString('fa-IR', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return d.toLocaleString('fa-IR');
  }
}

function getStatusBadgeStyle(canonicalStatus) {
  if (canonicalStatus === 'delivered' || canonicalStatus === 'paid' || canonicalStatus === 'ready_for_shipping') {
    return { bg: '#dcfce7', color: '#166534', border: '#86efac' };
  }
  if (['rejected', 'cancelled', 'expired', 'payment_rejected'].includes(canonicalStatus)) {
    return { bg: '#fee2e2', color: '#991b1b', border: '#fca5a5' };
  }
  if (['handed_to_carrier', 'in_transit', 'awaiting_payment'].includes(canonicalStatus)) {
    return { bg: '#dbeafe', color: '#1e40af', border: '#93c5fd' };
  }
  return { bg: '#fef3c7', color: '#92400e', border: '#fcd34d' };
}

function getPaymentBadgeStyle(paymentStatus) {
  if (paymentStatus === 'paid') {
    return { bg: '#dcfce7', color: '#166534', border: '#86efac' };
  }
  if (['rejected', 'failed'].includes(paymentStatus)) {
    return { bg: '#fee2e2', color: '#991b1b', border: '#fca5a5' };
  }
  if (['receipt_received', 'under_review', 'pending_verification'].includes(paymentStatus)) {
    return { bg: '#dbeafe', color: '#1e40af', border: '#93c5fd' };
  }
  return { bg: '#f1f5f9', color: '#334155', border: '#cbd5e1' };
}

/**
 * Pure hex/rgb RTL Persian A4 Invoice layout designed specifically for html2canvas -> jsPDF.
 * Using explicit hex colors avoids html2canvas parsing errors on Tailwind v4 oklch() tokens.
 * @param {{ order: any, settings?: Record<string, any>, includeCustomerPii?: boolean }} props
 */
export default function InvoiceDocument({ order, settings = {}, includeCustomerPii = false }) {
  if (!order) return null;

  const orderCode = order.orderCode || order.order_code || '—';
  const createdAt = order.createdAt || order.created_date || new Date().toISOString();
  const canonicalStatus = normalizeOrderStatus(order.status || 'awaiting_admin_confirmation');
  const statusLabel = STATUS_LABELS[canonicalStatus] || STATUS_LABELS[order.status] || order.status || '—';
  const paymentStatus = order.paymentStatus || order.payment_status || 'unpaid';
  const paymentLabel = PAYMENT_LABELS[paymentStatus] || paymentStatus || '—';
  const shippingMethod = order.shippingMethod || order.shipping_method || 'post';
  const shippingLabel = SHIPPING_LABELS[shippingMethod] || shippingMethod;
  const subtotal = Number(order.subtotal || 0);
  const discountAmount = Number(order.discountAmount ?? order.discount_amount ?? 0);
  const discountCode = order.discountCode || order.discount_code || '';
  const shippingCost = Number(order.shippingCost ?? order.shipping_cost ?? 0);
  const total = Number(order.total || Math.max(0, subtotal - discountAmount) + shippingCost);
  const items = Array.isArray(order.items) ? order.items : [];
  const hasUnitPrices = items.some((it) => Number(it.price) > 0 || Number(it.lineTotal) > 0);

  const storeName = settings.store_name || settings.storeName || 'NOVA SPORT';
  const storePhone = settings.phone || '09155834117';
  const storeAddress = settings.address || '';
  const storeInstagram = settings.instagram_id || settings.instagramId || '';
  const returnPolicy = settings.return_policy || settings.returnPolicy || '';
  const supportNote = settings.support_note || settings.supportNote || '';

  const customerName = order.customerName || order.customer_name || '';
  const customerPhone = order.phone || '';
  const customerAddress = order.address || '';
  const postalCode = order.postalCode || order.postal_code || '';
  const measurements = order.measurements || '';
  const carrier = order.carrier || '';
  const trackingCode = order.trackingCode || order.tracking_code || '';
  const paymentRef = order.paymentRef || order.payment_ref || '';
  const paidAt = order.paidAt || order.paid_at || null;
  const handedToCarrierAt = order.handedToCarrierAt || order.handed_to_carrier_at || null;
  const notes = order.notes || '';
  const rejectReason = order.rejectReason || order.reject_reason || '';

  const stStyle = getStatusBadgeStyle(canonicalStatus);
  const payStyle = getPaymentBadgeStyle(paymentStatus);

  const issuedAtLabel = formatInvoiceDate(new Date());

  return (
    <div
      dir="rtl"
      style={{
        width: '794px',
        minHeight: '1123px',
        backgroundColor: '#ffffff',
        color: '#0f172a',
        fontFamily: "'Vazirmatn', 'Tahoma', sans-serif",
        padding: '38px 42px',
        boxSizing: 'border-box',
        position: 'relative',
        lineHeight: 1.55,
      }}
    >
      {/* Top accent bar */}
      <div
        style={{
          height: '6px',
          background: 'linear-gradient(90deg, #dc2626 0%, #1d4ed8 55%, #0f172a 100%)',
          marginBottom: '22px',
        }}
      />

      {/* Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          paddingBottom: '20px',
          borderBottom: '1px solid #cbd5e1',
          marginBottom: '22px',
          gap: '16px',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px' }}>
            <div
              style={{
                width: '38px',
                height: '38px',
                backgroundColor: '#0f172a',
                color: '#ffffff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 900,
                fontSize: '18px',
                letterSpacing: '0.5px',
              }}
            >
              NS
            </div>
            <div>
              <div style={{ fontSize: '20px', fontWeight: 900, color: '#0f172a', letterSpacing: '0.5px' }}>
                {storeName}
              </div>
              <div style={{ fontSize: '11px', color: '#475569' }}>
                فروشگاه تخصصی پوشاک ورزشی حرفه‌ای
              </div>
            </div>
          </div>
          {storeAddress && (
            <div style={{ fontSize: '11px', color: '#475569', marginTop: '6px' }}>
              نشانی فروشگاه: {storeAddress}
            </div>
          )}
          <div style={{ fontSize: '11px', color: '#475569', marginTop: '2px' }}>
            تماس: <span dir="ltr">{storePhone}</span>
            {storeInstagram ? ` · اینستاگرام: ${storeInstagram}` : ''}
          </div>
        </div>

        <div style={{ textAlign: 'left', minWidth: '240px' }}>
          <div style={{ fontSize: '18px', fontWeight: 800, color: '#1d4ed8', marginBottom: '8px' }}>
            فاکتور رسمی خرید
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }}>
            <tbody>
              <tr>
                <td style={{ color: '#64748b', padding: '2px 0', textAlign: 'right' }}>شماره سفارش:</td>
                <td style={{ fontWeight: 700, color: '#0f172a', padding: '2px 0', textAlign: 'left', direction: 'ltr' }}>
                  {orderCode}
                </td>
              </tr>
              <tr>
                <td style={{ color: '#64748b', padding: '2px 0', textAlign: 'right' }}>تاریخ ثبت:</td>
                <td style={{ fontWeight: 600, color: '#0f172a', padding: '2px 0', textAlign: 'left' }}>
                  {formatInvoiceDate(createdAt)}
                </td>
              </tr>
              <tr>
                <td style={{ color: '#64748b', padding: '2px 0', textAlign: 'right' }}>تاریخ صدور فاکتور:</td>
                <td style={{ color: '#334155', padding: '2px 0', textAlign: 'left' }}>{issuedAtLabel}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Status strip */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          backgroundColor: '#f8fafc',
          border: '1px solid #e2e8f0',
          padding: '12px 16px',
          marginBottom: '20px',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '11px', color: '#475569', fontWeight: 600 }}>وضعیت سفارش:</span>
          <span
            style={{
              fontSize: '11px',
              fontWeight: 700,
              backgroundColor: stStyle.bg,
              color: stStyle.color,
              border: `1px solid ${stStyle.border}`,
              padding: '3px 10px',
            }}
          >
            {statusLabel}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '11px', color: '#475569', fontWeight: 600 }}>وضعیت پرداخت:</span>
          <span
            style={{
              fontSize: '11px',
              fontWeight: 700,
              backgroundColor: payStyle.bg,
              color: payStyle.color,
              border: `1px solid ${payStyle.border}`,
              padding: '3px 10px',
            }}
          >
            {paymentLabel}
          </span>
        </div>
      </div>

      {/* Customer & Shipping details */}
      <div
        style={{
          display: 'flex',
          gap: '14px',
          marginBottom: '22px',
        }}
      >
        {includeCustomerPii && (customerName || customerPhone || customerAddress) ? (
          <div
            style={{
              flex: 1.25,
              border: '1px solid #cbd5e1',
              padding: '14px 16px',
              backgroundColor: '#ffffff',
            }}
          >
            <div
              style={{
                fontSize: '12px',
                fontWeight: 800,
                color: '#0f172a',
                borderBottom: '1px solid #e2e8f0',
                paddingBottom: '6px',
                marginBottom: '8px',
              }}
            >
              مشخصات خریدار و گیرنده
            </div>
            <div style={{ fontSize: '12px', color: '#1e293b', marginBottom: '4px' }}>
              <strong>نام و نام خانوادگی:</strong> {customerName || '—'}
            </div>
            <div style={{ fontSize: '12px', color: '#1e293b', marginBottom: '4px' }}>
              <strong>شماره تماس:</strong> <span dir="ltr">{customerPhone || '—'}</span>
            </div>
            <div style={{ fontSize: '12px', color: '#1e293b', marginBottom: '4px' }}>
              <strong>کد پستی:</strong> <span dir="ltr">{postalCode || '—'}</span>
            </div>
            <div style={{ fontSize: '12px', color: '#1e293b' }}>
              <strong>نشانی تحویل:</strong> {customerAddress || '—'}
            </div>
          </div>
        ) : (
          <div
            style={{
              flex: 1.15,
              border: '1px solid #cbd5e1',
              padding: '14px 16px',
              backgroundColor: '#f8fafc',
            }}
          >
            <div
              style={{
                fontSize: '12px',
                fontWeight: 800,
                color: '#0f172a',
                borderBottom: '1px solid #e2e8f0',
                paddingBottom: '6px',
                marginBottom: '8px',
              }}
            >
              خلاصه امن فاکتور مشتری
            </div>
            <div style={{ fontSize: '11.5px', color: '#334155', lineHeight: 1.7 }}>
              این نسخه خلاصه رسمی سفارش با شماره پیگیری <strong dir="ltr">{orderCode}</strong> است. برای حفاظت از حریم خصوصی خریدار، اطلاعات نشانی و شماره تماس در نسخه عمومی نمایش داده نمی‌شود.
            </div>
          </div>
        )}

        <div
          style={{
            flex: 1,
            border: '1px solid #cbd5e1',
            padding: '14px 16px',
            backgroundColor: '#ffffff',
          }}
        >
          <div
            style={{
              fontSize: '12px',
              fontWeight: 800,
              color: '#0f172a',
              borderBottom: '1px solid #e2e8f0',
              paddingBottom: '6px',
              marginBottom: '8px',
            }}
          >
            اطلاعات ارسال و پرداخت
          </div>
          <div style={{ fontSize: '12px', color: '#1e293b', marginBottom: '4px' }}>
            <strong>روش ارسال:</strong> {shippingLabel}
          </div>
          {carrier && (
            <div style={{ fontSize: '12px', color: '#1e293b', marginBottom: '4px' }}>
              <strong>شرکت حمل:</strong> {carrier}
            </div>
          )}
          {trackingCode && (
            <div style={{ fontSize: '12px', color: '#1d4ed8', marginBottom: '4px' }}>
              <strong>کد رهگیری مرسوله:</strong> <span dir="ltr" style={{ fontWeight: 700 }}>{trackingCode}</span>
            </div>
          )}
          {handedToCarrierAt && (
            <div style={{ fontSize: '11.5px', color: '#334155', marginBottom: '4px' }}>
              <strong>تحویل به حمل:</strong> {formatInvoiceDate(handedToCarrierAt)}
            </div>
          )}
          {paymentRef && (
            <div style={{ fontSize: '12px', color: '#166534', marginBottom: '4px' }}>
              <strong>کد پیگیری پرداخت:</strong> <span dir="ltr" style={{ fontWeight: 700 }}>{paymentRef}</span>
            </div>
          )}
          {paidAt && (
            <div style={{ fontSize: '11.5px', color: '#334155' }}>
              <strong>زمان تأیید پرداخت:</strong> {formatInvoiceDate(paidAt)}
            </div>
          )}
        </div>
      </div>

      {/* Items table */}
      <div style={{ marginBottom: '20px' }}>
        <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a', marginBottom: '8px' }}>
          شرح اقلام سفارش
        </div>
        <table
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontSize: '12px',
            border: '1px solid #cbd5e1',
          }}
        >
          <thead>
            <tr style={{ backgroundColor: '#0f172a', color: '#ffffff' }}>
              <th style={{ padding: '10px 8px', textAlign: 'center', width: '40px', borderLeft: '1px solid #334155' }}>
                ردیف
              </th>
              <th style={{ padding: '10px 10px', textAlign: 'right', borderLeft: '1px solid #334155' }}>
                نام کالا / کد محصول
              </th>
              <th style={{ padding: '10px 8px', textAlign: 'center', width: '90px', borderLeft: '1px solid #334155' }}>
                سایز / رنگ
              </th>
              <th style={{ padding: '10px 8px', textAlign: 'center', width: '58px', borderLeft: hasUnitPrices ? '1px solid #334155' : 'none' }}>
                تعداد
              </th>
              {hasUnitPrices && (
                <>
                  <th style={{ padding: '10px 10px', textAlign: 'center', width: '115px', borderLeft: '1px solid #334155' }}>
                    قیمت واحد
                  </th>
                  <th style={{ padding: '10px 10px', textAlign: 'center', width: '125px' }}>
                    جمع ردیف
                  </th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {items.length > 0 ? (
              items.map((it, idx) => {
                const name = it.productName || it.name || 'محصول';
                const sku = it.variantSku || it.productCode || it.code || '';
                const size = it.size || '—';
                const color = it.color || '';
                const qty = Number(it.quantity ?? it.qty ?? 1);
                const unitPrice = Number(it.price || 0);
                const lineTotal = Number(it.lineTotal ?? unitPrice * qty);
                const fitFa = FIT_FA[it.fit] || '';
                const rowBg = idx % 2 === 0 ? '#ffffff' : '#f8fafc';

                return (
                  <tr key={it.id || `${sku}-${idx}`} style={{ backgroundColor: rowBg, borderTop: '1px solid #cbd5e1' }}>
                    <td style={{ padding: '10px 8px', textAlign: 'center', color: '#475569', borderLeft: '1px solid #e2e8f0' }}>
                      {(idx + 1).toLocaleString('fa-IR')}
                    </td>
                    <td style={{ padding: '10px 10px', textAlign: 'right', borderLeft: '1px solid #e2e8f0' }}>
                      <div style={{ fontWeight: 700, color: '#0f172a' }}>{name}</div>
                      {sku && (
                        <div style={{ fontSize: '10.5px', color: '#64748b', direction: 'ltr', textAlign: 'right' }}>
                          SKU: {sku}
                        </div>
                      )}
                      {(it.suggestedSize || fitFa || (includeCustomerPii && it.measurements)) && (
                        <div style={{ fontSize: '10.5px', color: '#1d4ed8', marginTop: '3px' }}>
                          {it.suggestedSize ? `پیشنهاد سایز: ${it.suggestedSize}` : ''}
                          {it.suggestedSize && fitFa ? ' · ' : ''}
                          {fitFa ? `فیت: ${fitFa}` : ''}
                          {includeCustomerPii && it.measurements ? ` · اندازه‌ها: ${it.measurements}` : ''}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '10px 8px', textAlign: 'center', borderLeft: '1px solid #e2e8f0' }}>
                      <div style={{ fontWeight: 700, color: '#0f172a' }}>{size}</div>
                      {color && <div style={{ fontSize: '10.5px', color: '#475569' }}>{color}</div>}
                    </td>
                    <td
                      style={{
                        padding: '10px 8px',
                        textAlign: 'center',
                        fontWeight: 700,
                        borderLeft: hasUnitPrices ? '1px solid #e2e8f0' : 'none',
                      }}
                    >
                      {qty.toLocaleString('fa-IR')}
                    </td>
                    {hasUnitPrices && (
                      <>
                        <td style={{ padding: '10px 10px', textAlign: 'center', color: '#334155', borderLeft: '1px solid #e2e8f0' }}>
                          {formatPrice(unitPrice)}
                        </td>
                        <td style={{ padding: '10px 10px', textAlign: 'center', fontWeight: 700, color: '#0f172a' }}>
                          {formatPrice(lineTotal)}
                        </td>
                      </>
                    )}
                  </tr>
                );
              })
            ) : (
              <tr style={{ backgroundColor: '#ffffff' }}>
                <td colSpan={hasUnitPrices ? 6 : 4} style={{ padding: '14px 12px', textAlign: 'right', color: '#334155' }}>
                  {order.itemsSummary || order.items_summary || 'جزئیات اقلام سفارش ثبت نشده است.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Measurements & Notes (Admin / own confirmation only) */}
      {(includeCustomerPii && measurements) || notes || rejectReason ? (
        <div style={{ marginBottom: '20px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {includeCustomerPii && measurements && (
            <div style={{ backgroundColor: '#eff6ff', border: '1px solid #bfdbfe', padding: '10px 14px', fontSize: '11.5px', color: '#1e3a8a' }}>
              <strong>اندازه‌های عددی ثبت‌شده مشتری: </strong>
              {measurements}
            </div>
          )}
          {notes && (
            <div style={{ backgroundColor: '#f8fafc', border: '1px solid #cbd5e1', padding: '10px 14px', fontSize: '11.5px', color: '#334155' }}>
              <strong>یادداشت سفارش: </strong>
              {notes}
            </div>
          )}
          {rejectReason && (
            <div style={{ backgroundColor: '#fef2f2', border: '1px solid #fecaca', padding: '10px 14px', fontSize: '11.5px', color: '#991b1b' }}>
              <strong>علت رد / لغو: </strong>
              {rejectReason}
            </div>
          )}
        </div>
      ) : null}

      {/* Financial Totals */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '28px' }}>
        <div style={{ width: '340px', border: '1px solid #cbd5e1', backgroundColor: '#f8fafc' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
            <tbody>
              <tr style={{ borderBottom: '1px solid #e2e8f0' }}>
                <td style={{ padding: '9px 14px', color: '#475569' }}>جمع کل کالاها</td>
                <td style={{ padding: '9px 14px', textAlign: 'left', fontWeight: 600, color: '#0f172a' }}>
                  {formatPrice(subtotal)}
                </td>
              </tr>
              {discountAmount > 0 && (
                <tr style={{ borderBottom: '1px solid #e2e8f0' }}>
                  <td style={{ padding: '9px 14px', color: '#dc2626' }}>
                    تخفیف{discountCode ? ` (${discountCode})` : ''}
                  </td>
                  <td style={{ padding: '9px 14px', textAlign: 'left', fontWeight: 700, color: '#dc2626' }}>
                    − {formatPrice(discountAmount)}
                  </td>
                </tr>
              )}
              <tr style={{ borderBottom: '1px solid #cbd5e1' }}>
                <td style={{ padding: '9px 14px', color: '#475569' }}>هزینه ارسال ({shippingLabel})</td>
                <td style={{ padding: '9px 14px', textAlign: 'left', fontWeight: 600, color: '#0f172a' }}>
                  {shippingCost > 0 ? formatPrice(shippingCost) : 'بر عهده مشتری (پس از تأیید)'}
                </td>
              </tr>
              <tr style={{ backgroundColor: '#1d4ed8', color: '#ffffff' }}>
                <td style={{ padding: '12px 14px', fontWeight: 800, fontSize: '13px' }}>مبلغ نهایی قابل پرداخت</td>
                <td style={{ padding: '12px 14px', textAlign: 'left', fontWeight: 900, fontSize: '14px' }}>
                  {formatPrice(total)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Verification & Policy Footer */}
      <div
        style={{
          borderTop: '1px solid #cbd5e1',
          paddingTop: '14px',
          display: 'flex',
          justifyContent: 'space-between',
          gap: '20px',
          alignItems: 'flex-start',
        }}
      >
        <div style={{ flex: 1, fontSize: '10.5px', color: '#475569', lineHeight: 1.75 }}>
          <div style={{ fontWeight: 700, color: '#0f172a', marginBottom: '4px' }}>شرایط و توضیحات فاکتور:</div>
          <div>
            • ثبت درخواست سفارش به منزله پرداخت نهایی نیست؛ ارسال سفارش تنها پس از تأیید دستی پرداخت توسط مدیریت فروشگاه انجام می‌شود.
          </div>
          {returnPolicy && <div>• {returnPolicy}</div>}
          {supportNote && <div>• {supportNote}</div>}
        </div>

        <div
          style={{
            width: '185px',
            border: '1px dashed #94a3b8',
            padding: '12px',
            textAlign: 'center',
            flexShrink: 0,
            backgroundColor: '#f8fafc',
          }}
        >
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#0f172a', marginBottom: '26px' }}>
            مهر و تأیید فروشگاه
          </div>
          <div style={{ fontSize: '10px', color: '#64748b' }}>{storeName}</div>
        </div>
      </div>
    </div>
  );
}
