import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { secrets } from 'base44:runtime';

// قفل رمز پنل مدیریت — رمز فقط از Secrets سرور خوانده می‌شود و هرگز در کد ذخیره نمی‌شود
const WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const attempts = new Map();

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e?.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ ok: false, error: 'forbidden' }, { status: 403 });

    const expectedPasscode = String(secrets.get('ADMIN_PANEL_PASSCODE') || '').trim();
    if (!expectedPasscode) {
      return Response.json(
        { ok: false, error: 'passcode_not_configured', message: 'رمز قفل دوم پنل هنوز روی سرور تنظیم نشده است.' },
        { status: 503 }
      );
    }

    const now = Date.now();
    const rec = attempts.get(user.id) || { count: 0, until: 0 };
    if (rec.until > now) {
      return Response.json(
        { ok: false, error: 'locked', message: 'تعداد تلاش‌های ناموفق زیاد بود. چند دقیقه بعد دوباره امتحان کنید.' },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const passcode = String(body.passcode || '').trim();

    if (passcode && passcode === expectedPasscode) {
      attempts.delete(user.id);
      return Response.json({ ok: true });
    }

    rec.count += 1;
    if (rec.count >= MAX_ATTEMPTS) {
      rec.count = 0;
      rec.until = now + WINDOW_MS;
    }
    attempts.set(user.id, rec);
    return Response.json({ ok: false, error: 'invalid_passcode', message: 'رمز پنل درست نیست.' }, { status: 401 });
  } catch (error) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}