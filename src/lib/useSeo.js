import { useEffect } from 'react';

const SITE = 'NOVA SPORT';
const DEFAULT_DESC =
  'نوا اسپرت — پوشاک ورزشی حرفه‌ای با سیستم پیشنهاد هوشمند سایز. سفارش آنلاین و دنبال کردن محصولات جدید در کانال تلگرام.';

function setMeta(attr, key, content) {
  if (!content) return;
  let el = document.head.querySelector(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function setLink(rel, href) {
  if (!href) return;
  let el = document.head.querySelector(`link[rel="${rel}"]`);
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', rel);
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function removeMeta(attr, key) {
  const el = document.head.querySelector(`meta[${attr}="${key}"]`);
  if (el) el.remove();
}

/**
 * @typedef {Object} SeoOptions
 * @property {string} [title]
 * @property {string} [description]
 * @property {string} [image]
 * @property {string} [type]
 * @property {string} [path]
 * @property {boolean} [noindex]
 * @property {number | string} [priceAmount]
 * @property {string} [priceCurrency]
 * @property {string} [availability]
 * @property {Record<string, any> | Array<Record<string, any>> | null} [jsonLd]
 */

/**
 * متادیتای اختصاصی هر صفحه: عنوان، توضیح، Open Graph، توییتر، canonical، تگ محصول و JSON-LD.
 * @param {SeoOptions} [options]
 */
export function useSeo({
  title,
  description,
  image,
  type = 'website',
  path,
  noindex,
  priceAmount,
  priceCurrency = 'IRT',
  availability,
  jsonLd,
} = {}) {
  const jsonLdSerialized = jsonLd ? JSON.stringify(jsonLd) : '';

  useEffect(() => {
    const fullTitle = title
      ? title.includes(SITE)
        ? title
        : `${title} — ${SITE}`
      : `${SITE} — سرعت، قدرت، دقت`;
    const desc = description || DEFAULT_DESC;
    const url = window.location.origin + (path || window.location.pathname);

    document.title = fullTitle;
    setMeta('name', 'description', desc);
    setMeta('property', 'og:title', fullTitle);
    setMeta('property', 'og:description', desc);
    setMeta('property', 'og:type', type);
    setMeta('property', 'og:url', url);
    setMeta('property', 'og:site_name', SITE);
    setMeta('name', 'twitter:card', image ? 'summary_large_image' : 'summary');
    setMeta('name', 'twitter:title', fullTitle);
    setMeta('name', 'twitter:description', desc);
    setMeta('name', 'robots', noindex ? 'noindex,nofollow' : 'index,follow');
    if (image) {
      setMeta('property', 'og:image', image);
      setMeta('name', 'twitter:image', image);
    }
    setLink('canonical', url);

    if (priceAmount != null && Number.isFinite(Number(priceAmount)) && Number(priceAmount) > 0) {
      setMeta('property', 'product:price:amount', String(Math.round(Number(priceAmount))));
      setMeta('property', 'product:price:currency', priceCurrency || 'IRT');
    } else {
      removeMeta('property', 'product:price:amount');
      removeMeta('property', 'product:price:currency');
    }

    if (availability) {
      setMeta('property', 'product:availability', availability);
    } else {
      removeMeta('property', 'product:availability');
    }

    // Remove stale SSR/CSR JSON-LD scripts managed by NOVA SEO before applying current route schema
    document.head
      .querySelectorAll('script[data-nova-seo="true"], script[data-nova-ssr-schema="true"]')
      .forEach((node) => node.remove());

    let scriptEl = null;
    if (jsonLdSerialized) {
      scriptEl = document.createElement('script');
      scriptEl.type = 'application/ld+json';
      scriptEl.setAttribute('data-nova-seo', 'true');
      scriptEl.text = jsonLdSerialized.replace(/</g, '\\u003c');
      document.head.appendChild(scriptEl);
    }

    return () => {
      if (scriptEl && scriptEl.parentNode) {
        scriptEl.parentNode.removeChild(scriptEl);
      }
    };
  }, [title, description, image, type, path, noindex, priceAmount, priceCurrency, availability, jsonLdSerialized]);
}