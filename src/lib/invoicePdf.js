import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import InvoiceDocument from '@/components/InvoiceDocument';

function sanitizeFileSegment(raw) {
  return String(raw || 'ORDER')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 48) || 'ORDER';
}

function waitForImages(container, timeoutMs = 4000) {
  const imgs = Array.from(container.querySelectorAll('img'));
  if (!imgs.length) return Promise.resolve();
  return new Promise((resolve) => {
    let remaining = imgs.length;
    const timer = setTimeout(resolve, timeoutMs);
    const done = () => {
      remaining -= 1;
      if (remaining <= 0) {
        clearTimeout(timer);
        resolve();
      }
    };
    for (const img of imgs) {
      if (img.complete) {
        done();
      } else {
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
      }
    }
  });
}

/**
 * Renders the Persian RTL InvoiceDocument off-screen, waits for Vazirmatn font loading,
 * captures it at 2x resolution via html2canvas, slices cleanly onto A4 jsPDF page(s),
 * and triggers an immediate PDF file download.
 */
export async function downloadOrderInvoicePdf({ order, settings = {}, includeCustomerPii = false }) {
  if (!order) {
    throw new Error('اطلاعات سفارش برای صدور فاکتور موجود نیست.');
  }

  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.position = 'fixed';
  host.style.left = '-10000px';
  host.style.top = '0';
  host.style.width = '794px';
  host.style.backgroundColor = '#ffffff';
  host.style.zIndex = '-1';
  host.style.pointerEvents = 'none';
  document.body.appendChild(host);

  const root = createRoot(host);

  try {
    root.render(
      createElement(InvoiceDocument, {
        order,
        settings,
        includeCustomerPii,
      })
    );

    if (document.fonts && typeof document.fonts.ready?.then === 'function') {
      await document.fonts.ready;
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await waitForImages(host);

    const target = /** @type {HTMLElement} */ (host.firstElementChild || host);
    const canvas = await html2canvas(target, {
      scale: 2,
      useCORS: true,
      backgroundColor: '#ffffff',
      logging: false,
      windowWidth: 794,
    });

    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    const pageWidthMm = pdf.internal.pageSize.getWidth();
    const pageHeightMm = pdf.internal.pageSize.getHeight();
    const imgWidthMm = pageWidthMm;
    const imgHeightMm = (canvas.height * imgWidthMm) / canvas.width;

    const imgData = canvas.toDataURL('image/jpeg', 0.94);

    if (imgHeightMm <= pageHeightMm + 1) {
      pdf.addImage(imgData, 'JPEG', 0, 0, imgWidthMm, Math.min(imgHeightMm, pageHeightMm));
    } else {
      let heightLeft = imgHeightMm;
      let position = 0;
      pdf.addImage(imgData, 'JPEG', 0, position, imgWidthMm, imgHeightMm);
      heightLeft -= pageHeightMm;

      while (heightLeft > 1) {
        position -= pageHeightMm;
        pdf.addPage();
        pdf.addImage(imgData, 'JPEG', 0, position, imgWidthMm, imgHeightMm);
        heightLeft -= pageHeightMm;
      }
    }

    const code = sanitizeFileSegment(order.orderCode || order.order_code || order.id);
    pdf.save(`NOVA-SPORT-Invoice-${code}.pdf`);
  } finally {
    root.unmount();
    if (host.parentNode) {
      host.parentNode.removeChild(host);
    }
  }
}
