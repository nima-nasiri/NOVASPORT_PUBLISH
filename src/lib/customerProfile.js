import { toAsciiDigits } from '@/lib/currency';

const MEAS_KEY = 'novasport_saved_measurements_v1';
const CHECKOUT_KEY = 'novasport_saved_checkout_v1';
const VALID_FITS = new Set(['snug', 'normal', 'loose']);

function sanitizeNumber(val) {
  if (val == null || val === '') return null;
  const clean = toAsciiDigits(String(val)).replace(/[٬,،]/g, '.').trim();
  const n = Number(clean);
  if (!Number.isFinite(n) || n < 10 || n > 350) return null;
  return Math.round(n * 10) / 10;
}

export function loadSavedMeasurements() {
  try {
    const raw = localStorage.getItem(MEAS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const rawMeas = parsed.measurements && typeof parsed.measurements === 'object' ? parsed.measurements : {};
    const measurements = {};
    for (const [k, v] of Object.entries(rawMeas)) {
      if (typeof k !== 'string' || !k.trim()) continue;
      const num = sanitizeNumber(v);
      if (num != null) measurements[k] = num;
    }
    if (Object.keys(measurements).length === 0) return null;
    const fit = VALID_FITS.has(parsed.fit) ? parsed.fit : 'normal';
    return { measurements, fit };
  } catch {
    return null;
  }
}

export function saveCustomerMeasurements(measurements, fit = 'normal') {
  try {
    if (!measurements || typeof measurements !== 'object') return;
    const prev = loadSavedMeasurements();
    const merged = { ...(prev?.measurements || {}) };
    let changed = false;
    for (const [k, v] of Object.entries(measurements)) {
      if (typeof k !== 'string' || !k.trim()) continue;
      const num = sanitizeNumber(v);
      if (num != null) {
        merged[k] = num;
        changed = true;
      }
    }
    if (!changed && Object.keys(merged).length === 0) return;
    const cleanFit = VALID_FITS.has(fit) ? fit : (prev?.fit || 'normal');
    localStorage.setItem(
      MEAS_KEY,
      JSON.stringify({
        measurements: merged,
        fit: cleanFit,
        updatedAt: Date.now(),
      })
    );
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export function clearSavedMeasurements() {
  try {
    localStorage.removeItem(MEAS_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function loadSavedCheckoutProfile() {
  try {
    const raw = localStorage.getItem(CHECKOUT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const name = String(parsed.name || '').trim().slice(0, 120);
    const phone = toAsciiDigits(String(parsed.phone || '')).trim().slice(0, 24);
    const address = String(parsed.address || '').trim().slice(0, 600);
    const postalCode = toAsciiDigits(String(parsed.postalCode || '')).trim().slice(0, 16);
    const shippingMethod = parsed.shippingMethod === 'tipax' ? 'tipax' : 'post';
    if (!name && !phone && !address && !postalCode) return null;
    return { name, phone, address, postalCode, shippingMethod };
  } catch {
    return null;
  }
}

export function saveCustomerCheckoutProfile(profile) {
  try {
    if (!profile || typeof profile !== 'object') return;
    const payload = {
      name: String(profile.name || '').trim().slice(0, 120),
      phone: toAsciiDigits(String(profile.phone || '')).trim().slice(0, 24),
      address: String(profile.address || '').trim().slice(0, 600),
      postalCode: toAsciiDigits(String(profile.postalCode || '')).trim().slice(0, 16),
      shippingMethod: profile.shippingMethod === 'tipax' ? 'tipax' : 'post',
      updatedAt: Date.now(),
    };
    if (!payload.name && !payload.phone && !payload.address && !payload.postalCode) return;
    localStorage.setItem(CHECKOUT_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export function clearSavedCheckoutProfile() {
  try {
    localStorage.removeItem(CHECKOUT_KEY);
  } catch {
    // Ignore storage errors
  }
}
