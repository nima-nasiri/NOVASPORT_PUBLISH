import { auth } from '@/lib/firebase';
import { getAdminCsrfHeaders } from '@/services/adminAuth';

async function buildVerifiedAdminHeaders(extra = {}) {
  const user = auth.currentUser;
  if (!user || user.isAnonymous) {
    const err = new Error('برای مدیریت مدیران، ابتدا با حساب Firebase Auth مدیر وارد شوید.');
    /** @type {Error & { code?: string }} */ (err).code = 'unauthenticated';
    throw err;
  }
  const idToken = await user.getIdToken(true);
  return getAdminCsrfHeaders({
    Authorization: `Bearer ${idToken}`,
    ...extra,
  });
}

export async function listAdmins() {
  const headers = await buildVerifiedAdminHeaders();
  const res = await fetch('/api/admin/admins', {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    return {
      ok: false,
      status: res.status,
      error: data.error || 'admins_list_failed',
      message: data.message || 'دریافت فهرست مدیران ناموفق بود.',
    };
  }
  return data;
}

export async function addAdminByEmail(email) {
  const headers = await buildVerifiedAdminHeaders({ 'Content-Type': 'application/json' });
  const res = await fetch('/api/admin/admins', {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({ email: String(email || '').trim().toLowerCase() }),
  });
  const data = await res.json().catch(() => ({}));
  return {
    ...data,
    ok: Boolean(res.ok && data?.ok),
    status: res.status,
  };
}

export async function setAdminActiveStatus(uid, active) {
  const headers = await buildVerifiedAdminHeaders({ 'Content-Type': 'application/json' });
  const res = await fetch(`/api/admin/admins/${encodeURIComponent(uid)}/status`, {
    method: 'PATCH',
    credentials: 'include',
    headers,
    body: JSON.stringify({ active: Boolean(active) }),
  });
  const data = await res.json().catch(() => ({}));
  return {
    ...data,
    ok: Boolean(res.ok && data?.ok),
    status: res.status,
  };
}

export const adminsService = {
  listAdmins,
  addAdminByEmail,
  setAdminActiveStatus,
};
