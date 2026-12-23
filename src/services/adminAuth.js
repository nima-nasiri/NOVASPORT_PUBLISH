/**
 * Password-Only Server-Side Admin Auth Service
 * Primary transport: HttpOnly, Secure, SameSite=None/Lax, Partitioned cookie managed by server.ts.
 * Fallback transport (strict third-party iframe browsers that strip cookies):
 * strictly in-memory revocable session token sent via X-Admin-Session header on same-origin requests.
 * NEVER persists passwords or session tokens in localStorage, sessionStorage, or IndexedDB.
 */

let inMemoryAdminSessionToken = '';

export function setInMemoryAdminSessionToken(token) {
  inMemoryAdminSessionToken = typeof token === 'string' ? token.trim() : '';
}

export function getInMemoryAdminSessionToken() {
  return inMemoryAdminSessionToken;
}

export function clearInMemoryAdminSessionToken() {
  inMemoryAdminSessionToken = '';
}

export function getAdminCsrfHeaders(extra = {}) {
  const headers = {
    'X-Requested-With': 'XMLHttpRequest',
    ...extra,
  };
  if (inMemoryAdminSessionToken) {
    headers['X-Admin-Session'] = inMemoryAdminSessionToken;
  }
  return headers;
}

export function clearLegacyClientSessionStorage() {
  try {
    sessionStorage.removeItem('nova_admin_unlock_token');
    sessionStorage.removeItem('nova_admin_unlock_exp');
    sessionStorage.removeItem('nova_admin_unlock_uid');
    sessionStorage.removeItem('nova_admin_unlock');
  } catch {
    // ignore storage failures
  }
}

export function notifyAdminSessionExpired(message) {
  clearInMemoryAdminSessionToken();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('nova:admin-session-expired', {
        detail: { message: message || 'نشست مدیریت منقضی شده است. لطفاً دوباره وارد شوید.' },
      })
    );
  }
}

export async function fetchAdminSession() {
  try {
    const res = await fetch('/api/admin/session', {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers: getAdminCsrfHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok || !data?.authenticated) {
      clearInMemoryAdminSessionToken();
      return {
        authenticated: false,
        configured: data?.configured !== false,
        expiresAt: null,
        actorLabel: 'مدیر فروشگاه',
        firestoreAuthReady: false,
        firestoreAuthStatus: null,
        firebaseUid: null,
        pendingFirebaseUid: null,
        firebaseErrorCode: null,
        adminDocStatus: null,
      };
    }
    if (data.sessionToken) {
      setInMemoryAdminSessionToken(data.sessionToken);
    }
    return {
      authenticated: true,
      configured: data.configured !== false,
      authMethod: data.authMethod || null,
      adminRole: data.adminRole || null,
      expiresAt: data.expiresAt || null,
      actorLabel: data.actorLabel || 'مدیر فروشگاه',
      firestoreAuthReady: Boolean(data.firestoreAuthReady),
      firestoreAuthStatus: data.firestoreAuthStatus || null,
      firebaseUid: data.firebaseUid || null,
      pendingFirebaseUid: data.pendingFirebaseUid || null,
      firebaseErrorCode: data.firebaseErrorCode || null,
      adminDocStatus: data.adminDocStatus ?? null,
    };
  } catch {
    return {
      authenticated: false,
      configured: true,
      authMethod: null,
      adminRole: null,
      expiresAt: null,
      actorLabel: 'مدیر فروشگاه',
      firestoreAuthReady: false,
      firestoreAuthStatus: null,
      firebaseUid: null,
      pendingFirebaseUid: null,
      firebaseErrorCode: null,
      adminDocStatus: null,
    };
  }
}

export async function exchangeFirebaseIdTokenForSession(idToken) {
  const cleanToken = String(idToken || '').trim();
  if (!cleanToken) {
    return { ok: false, error: 'missing_firebase_token', message: 'توکن احراز هویت Firebase Auth موجود نیست.' };
  }
  try {
    const res = await fetch('/api/admin/firebase-session', {
      method: 'POST',
      credentials: 'include',
      headers: getAdminCsrfHeaders({
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cleanToken}`,
      }),
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok && data?.authenticated) {
      clearLegacyClientSessionStorage();
      if (data.sessionToken) {
        setInMemoryAdminSessionToken(data.sessionToken);
      }
      return {
        ok: true,
        authenticated: true,
        authMethod: 'firebase_client',
        adminRole: data.adminRole || 'admin',
        expiresAt: data.expiresAt || null,
        actorLabel: data.actorLabel || 'مدیر فروشگاه',
        firebaseUid: data.firebaseUid || null,
        adminDocStatus: data.adminDocStatus ?? 200,
      };
    }
    return {
      ok: false,
      status: res.status,
      error: data.error || 'firebase_session_failed',
      message: data.message || 'ایجاد نشست امن سرور با توکن Firebase Auth ناموفق بود.',
    };
  } catch {
    return {
      ok: false,
      error: 'network_error',
      message: 'ارتباط با سرور برای همگام‌سازی نشست مدیریت برقرار نشد.',
    };
  }
}

export async function loginAdmin(password) {
  const res = await fetch('/api/admin/login', {
    method: 'POST',
    credentials: 'include',
    headers: getAdminCsrfHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ password: String(password || '') }),
  });
  const data = await res.json().catch(() => ({}));

  if (res.ok && data?.ok && data?.authenticated) {
    clearLegacyClientSessionStorage();
    if (data.sessionToken) {
      setInMemoryAdminSessionToken(data.sessionToken);
    }
    return {
      ok: true,
      authenticated: true,
      authMethod: 'password_legacy',
      expiresAt: data.expiresAt || null,
      actorLabel: data.actorLabel || 'مدیر فروشگاه',
      firestoreAuthReady: Boolean(data.firestoreAuthReady),
      firestoreAuthStatus: data.firestoreAuthStatus || null,
      firebaseUid: data.firebaseUid || null,
      pendingFirebaseUid: data.pendingFirebaseUid || null,
      firebaseErrorCode: data.firebaseErrorCode || null,
      adminDocStatus: data.adminDocStatus ?? null,
    };
  }

  return {
    ok: false,
    status: res.status,
    error: data.error || 'login_failed',
    remainingAttempts: typeof data.remainingAttempts === 'number' ? data.remainingAttempts : undefined,
    retryAfterSec: typeof data.retryAfterSec === 'number' ? data.retryAfterSec : undefined,
    message: data.message || 'ورود به پنل مدیریت ناموفق بود.',
  };
}

export async function logoutAdmin() {
  clearLegacyClientSessionStorage();
  try {
    await fetch('/api/admin/logout', {
      method: 'POST',
      credentials: 'include',
      headers: getAdminCsrfHeaders({ 'Content-Type': 'application/json' }),
    });
  } catch {
    // ignore network failure during logout cleanup
  } finally {
    clearInMemoryAdminSessionToken();
  }
  return { ok: true };
}

export const adminAuthService = {
  getAdminCsrfHeaders,
  getInMemoryAdminSessionToken,
  setInMemoryAdminSessionToken,
  clearInMemoryAdminSessionToken,
  clearLegacyClientSessionStorage,
  notifyAdminSessionExpired,
  fetchAdminSession,
  exchangeFirebaseIdTokenForSession,
  loginAdmin,
  logoutAdmin,
};
