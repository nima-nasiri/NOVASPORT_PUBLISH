/**
 * Pure policy helpers for admin allowlist management (zero external dependencies).
 * Shared by server.ts endpoints and isolated automated verification tests.
 */

export const VALID_ADMIN_UID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
export const VALID_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const ALLOWED_ADMIN_ROLES = new Set(['owner', 'admin']);

export interface AdminEntrySummary {
  uid: string;
  email: string;
  role: string;
  active: boolean;
}

export function isValidAdminUid(uid: string): boolean {
  return VALID_ADMIN_UID_REGEX.test(String(uid || '').trim());
}

export function isValidAdminEmail(email: string): boolean {
  const clean = String(email || '').trim().toLowerCase();
  return clean.length >= 5 && clean.length <= 254 && VALID_EMAIL_REGEX.test(clean);
}

export function isActiveAdminEntry(entry: Partial<AdminEntrySummary> | null | undefined): boolean {
  if (!entry || typeof entry !== 'object') return false;
  return entry.active === true && ALLOWED_ADMIN_ROLES.has(String(entry.role || '').trim());
}

export function evaluateAdminDeactivationPolicy({
  callerUid,
  targetUid,
  admins,
}: {
  callerUid: string;
  targetUid: string;
  admins: AdminEntrySummary[];
}): { ok: true } | { ok: false; status: number; error: string; message: string } {
  const cleanCaller = String(callerUid || '').trim();
  const cleanTarget = String(targetUid || '').trim();

  if (!isValidAdminUid(cleanTarget)) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_uid',
      message: 'شناسه کاربر (UID) نامعتبر است.',
    };
  }

  if (cleanTarget === cleanCaller) {
    return {
      ok: false,
      status: 409,
      error: 'self_deactivation_blocked',
      message: 'شما نمی‌توانید دسترسی مدیریتی خودتان را غیرفعال کنید.',
    };
  }

  const target = admins.find((a) => a.uid === cleanTarget);
  if (!target) {
    return {
      ok: false,
      status: 404,
      error: 'admin_not_found',
      message: 'سند این مدیر در کالکشن admins یافت نشد.',
    };
  }

  if (!isActiveAdminEntry(target)) {
    return { ok: true };
  }

  const activeCount = admins.filter(isActiveAdminEntry).length;
  if (activeCount <= 1) {
    return {
      ok: false,
      status: 409,
      error: 'last_admin_blocked',
      message: 'امکان غیرفعال‌کردن آخرین مدیر فعال فروشگاه وجود ندارد.',
    };
  }

  return { ok: true };
}

export const STARTER_TIER_ADMIN_MGMT_MESSAGE =
  'پروژه فعلی روی پلن Google AI Studio Starter Tier قرار دارد؛ بنابراین سرور اجازه استفاده از Firebase Admin SDK برای جست‌وجوی خودکار UID از روی ایمیل (getUserByEmail) یا نوشتن مستقیم در کالکشن قفل‌شده admins/{uid} را ندارد. بدون تغییر در قوانین امنیتی، افزودن یا غیرفعال‌کردن مدیر باید از طریق Firebase Console انجام شود (یا پس از ارتقای پروژه به Google Cloud استاندارد با IAM فعال گردد).';
