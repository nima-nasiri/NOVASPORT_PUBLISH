import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  signInAnonymously,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  setPersistence,
  browserLocalPersistence,
  inMemoryPersistence,
  onAuthStateChanged,
  getIdTokenResult,
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  doc,
  getDoc,
  getDocFromServer,
  disableNetwork,
  enableNetwork,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { getInMemoryAdminSessionToken } from '@/services/adminAuth';

export const EXPECTED_PROJECT_ID = 'vibrant-abbey-41w5c';
export const EXPECTED_DATABASE_ID = 'ai-studio-novasportstore-225c8eaf-d315-4482-a89c-406c252ccefb';
export const ALLOWED_ADMIN_ROLES = Object.freeze(['owner', 'admin']);

// Scoped same-origin Firestore proxy header injector for environments where third-party
// iframe policies block SameSite=None cookies. ONLY targets this origin's Firestore proxy paths
// (/google.firestore.v1.Firestore/ and /v1/projects/) and uses the strictly in-memory session token.
function isSameOriginFirestoreProxyUrl(rawUrl) {
  if (typeof window === 'undefined' || !rawUrl) return false;
  try {
    const resolved = new URL(String(rawUrl), window.location.origin);
    if (resolved.origin !== window.location.origin) return false;
    return (
      resolved.pathname.startsWith('/google.firestore.v1.Firestore/') ||
      resolved.pathname.startsWith('/v1/projects/')
    );
  } catch {
    return false;
  }
}

function installFirestoreAdminSessionTransport() {
  if (typeof window === 'undefined' || window.__novaFirestoreTransportInstalled) return;
  window.__novaFirestoreTransportInstalled = true;

  // 1) Patch window.fetch strictly for same-origin Firestore proxy paths (safe against getter-only window.fetch)
  if (typeof window.fetch === 'function') {
    try {
      const nativeFetch = window.fetch.bind(window);
      const novaScopedFetch = function novaScopedFetch(input, init) {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
        const token = getInMemoryAdminSessionToken();
        if (token && isSameOriginFirestoreProxyUrl(url)) {
          const nextInit = { ...(init || {}), credentials: 'include' };
          const headers = new Headers(
            init?.headers || (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined)
          );
          if (!headers.has('X-Admin-Session')) {
            headers.set('X-Admin-Session', token);
          }
          nextInit.headers = headers;
          return nativeFetch(input, nextInit);
        }
        return nativeFetch(input, init);
      };

      const desc =
        Object.getOwnPropertyDescriptor(window, 'fetch') ||
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(window) || {}, 'fetch');
      if (!desc || desc.writable) {
        window.fetch = novaScopedFetch;
      } else if (desc.configurable) {
        Object.defineProperty(window, 'fetch', {
          configurable: true,
          writable: true,
          value: novaScopedFetch,
        });
      }
      // If window.fetch is getter-only and non-configurable, skip patching fetch silently;
      // Firestore uses experimentalForceLongPolling (XMLHttpRequest), which injects X-Admin-Session below.
    } catch {
      // Never block app boot if the host environment locks window.fetch
    }
  }

  // 2) Patch XMLHttpRequest (used by Firestore WebChannel long-polling) strictly for same-origin Firestore proxy paths
  if (typeof window.XMLHttpRequest === 'function') {
    try {
      const origOpen = window.XMLHttpRequest.prototype.open;
      const origSend = window.XMLHttpRequest.prototype.send;
      window.XMLHttpRequest.prototype.open = function novaScopedXhrOpen(method, url, ...rest) {
        this.__novaIsFirestoreProxy = isSameOriginFirestoreProxyUrl(url);
        return origOpen.call(this, method, url, ...rest);
      };
      window.XMLHttpRequest.prototype.send = function novaScopedXhrSend(body) {
        if (this.__novaIsFirestoreProxy) {
          const token = getInMemoryAdminSessionToken();
          if (token) {
            try {
              this.setRequestHeader('X-Admin-Session', token);
            } catch {
              // ignore if state doesn't allow setting header
            }
          }
        }
        return origSend.call(this, body);
      };
    } catch {
      // Ignore if host environment freezes XMLHttpRequest.prototype
    }
  }
}

installFirestoreAdminSessionTransport();

// Initialize Firebase using the official AI Studio provisioned configuration.
// Note: Firebase Storage is intentionally NOT initialized; product images use Cloudinary.
export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

// Route browser Firestore traffic through the app's own same-origin Express proxy
// (/google.firestore.v1.Firestore/* and /v1/projects/.../databases/.../*) with long polling.
// Eliminates 10s offline timeouts on restricted networks/VPNs/iframes while keeping
// Google Cloud Firestore as the sole enforcer of firestore.rules.
function createFirestoreDb() {
  const settings = {
    experimentalForceLongPolling: true,
    experimentalLongPollingOptions: { timeoutSeconds: 10 },
  };
  if (typeof window !== 'undefined' && window.location?.host) {
    settings.host = window.location.host;
    settings.ssl = window.location.protocol === 'https:';
  }
  try {
    return initializeFirestore(
      app,
      settings,
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = createFirestoreDb();
export const auth = getAuth(app);

// Explicitly persist the signed-in admin Firebase Auth session across browser refreshes.
// Falls back cleanly to in-memory persistence if storage is blocked in a restricted iframe.
let authPersistenceReadyPromise = null;
export function ensureAuthPersistence() {
  if (typeof window === 'undefined') {
    return Promise.resolve('none');
  }
  if (!authPersistenceReadyPromise) {
    authPersistenceReadyPromise = setPersistence(auth, browserLocalPersistence)
      .then(() => 'local')
      .catch(async () => {
        try {
          await setPersistence(auth, inMemoryPersistence);
          return 'memory';
        } catch {
          return 'default';
        }
      });
  }
  return authPersistenceReadyPromise;
}

if (typeof window !== 'undefined') {
  void ensureAuthPersistence();
}

/**
 * Verifies the active Firebase configuration targets the exact expected NOVA SPORT
 * project and dedicated Firestore database (never silently falling back to "(default)").
 */
export function verifyFirebaseTargetConfig(cfg = firebaseConfig) {
  const projectId = String(cfg?.projectId || '').trim();
  const databaseId = String(cfg?.firestoreDatabaseId || '').trim();
  if (projectId !== EXPECTED_PROJECT_ID) {
    return {
      ok: false,
      code: 'project_mismatch',
      projectId,
      databaseId,
      message: `عدم تطابق پروژه Firebase: پروژه فعلی «${projectId || 'نامشخص'}» است و باید «${EXPECTED_PROJECT_ID}» باشد.`,
    };
  }
  if (!databaseId || databaseId === '(default)' || databaseId !== EXPECTED_DATABASE_ID) {
    return {
      ok: false,
      code: 'database_mismatch',
      projectId,
      databaseId,
      message: `عدم تطابق دیتابیس Firestore: شناسه فعلی «${databaseId || '(default)'}» است و باید «${EXPECTED_DATABASE_ID}» باشد.`,
    };
  }
  return { ok: true, code: null, projectId, databaseId, message: '' };
}

/**
 * Translates Firebase Auth & admin verification errors into exact, clear Persian messages.
 */
export function mapFirebaseAuthError(error) {
  const code = String(error?.code || '').trim().toLowerCase();
  const raw = String(error?.message || error || '');

  if (code === 'project_mismatch' || code === 'database_mismatch') {
    return raw || 'پیکربندی پروژه یا دیتابیس Firebase با محیط NOVA SPORT تطابق ندارد.';
  }
  if (code === 'auth/wrong-password') {
    return 'رمز عبور واردشده نادرست است (auth/wrong-password).';
  }
  if (code === 'auth/invalid-credential' || code === 'auth/invalid-login-credentials') {
    return 'ایمیل یا رمز عبور Firebase Auth نادرست است (auth/invalid-credential).';
  }
  if (code === 'auth/user-not-found') {
    return 'کاربری با این ایمیل در Firebase Authentication یافت نشد (auth/user-not-found).';
  }
  if (code === 'auth/invalid-email') {
    return 'ساختار ایمیل واردشده معتبر نیست (auth/invalid-email).';
  }
  if (code === 'auth/user-disabled') {
    return 'این حساب کاربری در Firebase Authentication غیرفعال شده است (auth/user-disabled).';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'ورود با ایمیل/رمز عبور در Firebase Authentication فعال نیست (auth/operation-not-allowed). لطفاً در Firebase Console ← Authentication ← Sign-in method گزینه Email/Password را فعال کنید.';
  }
  if (code === 'auth/too-many-requests') {
    return 'تعداد تلاش‌های ورود بیش از حد مجاز بوده است. لطفاً چند دقیقه بعد دوباره تلاش کنید (auth/too-many-requests).';
  }
  if (code === 'auth/network-request-failed') {
    return 'ارتباط با سرویس احراز هویت Firebase برقرار نشد (auth/network-request-failed). اتصال اینترنت یا شبکه را بررسی کنید.';
  }
  if (code === 'auth/missing-password') {
    return 'لطفاً رمز عبور حساب Firebase Auth مدیر را وارد کنید.';
  }
  if (code === 'auth/missing-email') {
    return 'لطفاً ایمیل حساب Firebase Auth مدیر را وارد کنید.';
  }
  if (code === 'permission-denied' || /permission[_ ]denied|missing or insufficient permissions/i.test(raw)) {
    return 'دسترسی به سند admins/{uid} توسط قوانین امنیتی Firestore رد شد (403 PERMISSION_DENIED). اطمینان حاصل کنید سند admins/{uid} برای همین کاربر با active: true و role برابر admin یا owner وجود دارد.';
  }
  if (code === 'admin_not_found') {
    return 'این حساب در کالکشن admins ثبت نشده است و مجوز ورود به پنل مدیریت ندارد.';
  }
  if (code === 'admin_inactive') {
    return 'سند admins این حساب غیرفعال است (active باید true باشد).';
  }
  if (code === 'admin_role_invalid') {
    return 'نقش (role) این حساب در admins مجاز نیست (فقط owner یا admin مجاز است).';
  }
  if (code === 'unsupported_provider') {
    return 'ورود مدیر فقط با حساب ایمیل/رمز عبور Firebase Auth (provider=password) مجاز است.';
  }
  if (code === 'unauthenticated') {
    return 'هیچ نشست فعال Firebase Auth برای مدیر یافت نشد. لطفاً با ایمیل و رمز مدیر وارد شوید.';
  }
  return raw || 'ورود با Firebase Auth ناموفق بود.';
}

/**
 * Pure validator matching firestore.rules `isAdmin()` contract strictly.
 */
export function validateAdminRecord(uid, exists, data) {
  if (!uid || typeof uid !== 'string') {
    return { ok: false, code: 'unauthenticated', message: mapFirebaseAuthError({ code: 'unauthenticated' }) };
  }
  if (!exists || !data || typeof data !== 'object') {
    return {
      ok: false,
      code: 'admin_not_found',
      message: `سند admins/${uid} در دیتابیس یافت نشد. فقط حساب‌های ثبت‌شده در admins اجازه مدیریت دارند.`,
    };
  }
  if (data.active !== true) {
    return {
      ok: false,
      code: 'admin_inactive',
      message: `سند admins/${uid} فعال نیست (فیلد active باید دقیقاً true باشد).`,
    };
  }
  const role = String(data.role || '').trim();
  if (!ALLOWED_ADMIN_ROLES.includes(role)) {
    return {
      ok: false,
      code: 'admin_role_invalid',
      message: `نقش «${role || 'نامشخص'}» در admins/${uid} مجاز نیست (باید owner یا admin باشد).`,
    };
  }
  return { ok: true, code: null, role, message: '' };
}

/**
 * Waits for Firebase Client Auth to finish restoring persisted state via onAuthStateChanged.
 */
export function waitForFirebaseAuthReady(timeoutMs = 5000, authInstance = auth) {
  if (typeof authInstance?.authStateReady === 'function') {
    return Promise.race([
      authInstance.authStateReady().then(() => authInstance.currentUser ?? null),
      new Promise((resolve) => setTimeout(() => resolve(authInstance.currentUser ?? null), timeoutMs)),
    ]);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (user) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        unsub?.();
      } catch {
        // ignore unsubscribe errors
      }
      resolve(user ?? null);
    };
    const timer = setTimeout(() => finish(authInstance?.currentUser ?? null), timeoutMs);
    let unsub = null;
    try {
      unsub = onAuthStateChanged(
        authInstance,
        (user) => finish(user),
        () => finish(null)
      );
    } catch {
      finish(authInstance?.currentUser ?? null);
    }
  });
}

/**
 * Verifies the currently signed-in Firebase Client Auth user against BOTH:
 * 1) Target projectId & dedicated firestoreDatabaseId
 * 2) Non-anonymous password provider & fresh ID token
 * 3) Direct Client SDK read of admins/{currentUser.uid} (active === true && role in ['owner', 'admin'])
 */
export async function verifyAdminClientAuth(options = {}) {
  const {
    forceRefreshToken = false,
    skipWaitForAuthReady = false,
    authInstance = auth,
    dbInstance = db,
    docFn = doc,
    getDocFn = getDoc,
    getIdTokenResultFn = getIdTokenResult,
    cfg = firebaseConfig,
  } = options;

  const targetCheck = verifyFirebaseTargetConfig(cfg);
  if (!targetCheck.ok) {
    return {
      ok: false,
      code: targetCheck.code,
      status: targetCheck.code,
      uid: null,
      email: null,
      role: null,
      provider: null,
      idToken: '',
      adminDocStatus: null,
      message: targetCheck.message,
    };
  }

  let user = authInstance?.currentUser ?? null;
  if (!user && !skipWaitForAuthReady) {
    user = await waitForFirebaseAuthReady(5000, authInstance);
  }
  if (!user || !user.uid) {
    return {
      ok: false,
      code: 'unauthenticated',
      status: 'unauthenticated',
      uid: null,
      email: null,
      role: null,
      provider: null,
      idToken: '',
      adminDocStatus: null,
      message: mapFirebaseAuthError({ code: 'unauthenticated' }),
    };
  }

  if (user.isAnonymous) {
    return {
      ok: false,
      code: 'unsupported_provider',
      status: 'unsupported_provider',
      uid: user.uid,
      email: null,
      role: null,
      provider: 'anonymous',
      idToken: '',
      adminDocStatus: null,
      message: mapFirebaseAuthError({ code: 'unsupported_provider' }),
    };
  }

  let tokenResult = null;
  try {
    tokenResult = await getIdTokenResultFn(user, forceRefreshToken);
  } catch (err) {
    const code = String(err?.code || 'unauthenticated');
    return {
      ok: false,
      code,
      status: 'token_error',
      uid: user.uid,
      email: user.email || null,
      role: null,
      provider: null,
      idToken: '',
      adminDocStatus: null,
      message: mapFirebaseAuthError(err),
    };
  }

  const provider = String(tokenResult?.signInProvider || '').trim();
  const idToken = String(tokenResult?.token || '').trim();
  if (provider !== 'password') {
    return {
      ok: false,
      code: 'unsupported_provider',
      status: 'unsupported_provider',
      uid: user.uid,
      email: user.email || null,
      role: null,
      provider: provider || null,
      idToken: '',
      adminDocStatus: null,
      message: mapFirebaseAuthError({ code: 'unsupported_provider' }),
    };
  }
  if (!idToken) {
    return {
      ok: false,
      code: 'unauthenticated',
      status: 'token_error',
      uid: user.uid,
      email: user.email || null,
      role: null,
      provider,
      idToken: '',
      adminDocStatus: null,
      message: 'دریافت Firebase ID Token ناموفق بود. لطفاً دوباره وارد شوید.',
    };
  }

  try {
    const adminRef = docFn(dbInstance, 'admins', user.uid);
    const adminSnap = await getDocFn(adminRef);
    const exists = typeof adminSnap?.exists === 'function' ? adminSnap.exists() : Boolean(adminSnap?.exists);
    const data = exists && typeof adminSnap?.data === 'function' ? adminSnap.data() : adminSnap?.data;
    const recordCheck = validateAdminRecord(user.uid, exists, data);
    if (!recordCheck.ok) {
      return {
        ok: false,
        code: recordCheck.code,
        status: 'not_in_admins_collection',
        uid: user.uid,
        email: user.email || null,
        role: null,
        provider,
        idToken: '',
        adminDocStatus: exists ? 200 : 404,
        message: recordCheck.message,
      };
    }
    return {
      ok: true,
      code: null,
      status: 'ready',
      user,
      uid: user.uid,
      email: user.email || null,
      role: recordCheck.role,
      provider,
      idToken,
      adminDocStatus: 200,
      message: '',
    };
  } catch (err) {
    const rawCode = String(err?.code || '').toLowerCase();
    const isPerm = rawCode === 'permission-denied';
    return {
      ok: false,
      code: rawCode || 'admin_doc_read_failed',
      status: isPerm ? 'not_in_admins_collection' : 'error',
      uid: user.uid,
      email: user.email || null,
      role: null,
      provider,
      idToken: '',
      adminDocStatus: isPerm ? 403 : null,
      message: isPerm
        ? `خواندن سند admins/${user.uid} رد شد (403 PERMISSION_DENIED). اطمینان حاصل کنید سند admins/${user.uid} با active: true و role برابر owner یا admin موجود است.`
        : mapFirebaseAuthError(err),
    };
  }
}

/**
 * Throws a structured error unless a valid Firebase Client Auth admin session is active
 * with a freshly refreshed ID token and a verified admins/{uid} document.
 */
export async function assertActiveAdminFirebaseSession(options = {}) {
  const res = await verifyAdminClientAuth({ forceRefreshToken: true, ...options });
  if (!res.ok) {
    /** @type {Error & { code?: string }} */
    const err = new Error(res.message || 'نشست احراز هویت Firebase Auth مدیر معتبر نیست.');
    err.code =
      res.code === 'unauthenticated' || res.code === 'token_error'
        ? 'unauthenticated'
        : 'permission-denied';
    throw err;
  }
  return res;
}

/**
 * Signs the store admin into Firebase Client Auth using Email/Password, verifies
 * target projectId/databaseId and admins/{uid}, and signs out immediately if unauthorized.
 */
export async function signInAdminWithEmailPassword(email, password) {
  const targetCheck = verifyFirebaseTargetConfig();
  if (!targetCheck.ok) {
    return {
      ok: false,
      code: targetCheck.code,
      status: targetCheck.code,
      message: targetCheck.message,
    };
  }

  const cleanEmail = String(email || '').trim();
  const rawPassword = String(password || '');
  if (!cleanEmail) {
    return { ok: false, code: 'auth/missing-email', message: mapFirebaseAuthError({ code: 'auth/missing-email' }) };
  }
  if (!rawPassword) {
    return { ok: false, code: 'auth/missing-password', message: mapFirebaseAuthError({ code: 'auth/missing-password' }) };
  }

  await ensureAuthPersistence();

  try {
    await signInWithEmailAndPassword(auth, cleanEmail, rawPassword);
  } catch (err) {
    return {
      ok: false,
      code: String(err?.code || 'auth/invalid-credential'),
      message: mapFirebaseAuthError(err),
    };
  }

  // Ensure Firestore opens a fresh authenticated stream carrying the new user's ID token
  await resetFirestoreConnection();

  const verification = await verifyAdminClientAuth({ forceRefreshToken: true, skipWaitForAuthReady: true });
  if (!verification.ok) {
    await signOutUser();
    await resetFirestoreConnection();
    return {
      ok: false,
      code: verification.code,
      status: verification.status,
      pendingFirebaseUid: verification.uid || null,
      adminDocStatus: verification.adminDocStatus ?? null,
      message: verification.message,
    };
  }

  return verification;
}

export const PASSWORD_RESET_GENERIC_SUCCESS_MESSAGE =
  'اگر این ایمیل در سیستم ثبت شده باشد، لینک بازیابی رمز عبور ارسال شد. لطفاً صندوق ورودی (Inbox) و پوشه هرزنامه (Spam / Junk) ایمیل خود را بررسی کنید و پس از تعیین رمز جدید، با همان ایمیل و رمز جدید وارد شوید.';

const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Builds a strict same-origin continue URL for Firebase password reset emails.
 * Only permits https origins (or localhost/127.0.0.1 for local dev) and always targets /login?reset=1.
 */
export function resolveSafeResetContinueUrl(explicitOrigin) {
  const rawOrigin =
    explicitOrigin !== undefined
      ? String(explicitOrigin || '').trim()
      : typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : '';
  if (!rawOrigin) return '';
  try {
    const parsed = new URL(rawOrigin);
    const isHttps = parsed.protocol === 'https:';
    const isLocalHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (!isHttps && !isLocalHttp) return '';
    return `${parsed.origin}/login?reset=1`;
  } catch {
    return '';
  }
}

/**
 * Sends a Firebase Authentication password reset email for an existing account only.
 * - Never creates a new account and never alters UID, admins/{uid}, or active sessions.
 * - Anti-enumeration: auth/user-not-found returns the exact same generic success response.
 * - If the current origin is not yet in Firebase Authorized Domains, safely retries with
 *   the project's default hosted action domain so reset email delivery still works.
 */
export async function requestAdminPasswordReset(email, options = {}) {
  const {
    authInstance = auth,
    sendPasswordResetEmailFn = sendPasswordResetEmail,
    cfg = firebaseConfig,
    origin,
  } = options;

  const targetCheck = verifyFirebaseTargetConfig(cfg);
  if (!targetCheck.ok) {
    return {
      ok: false,
      code: targetCheck.code,
      usedDefaultContinueUrl: false,
      message: targetCheck.message,
    };
  }

  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) {
    return {
      ok: false,
      code: 'auth/missing-email',
      usedDefaultContinueUrl: false,
      message: 'لطفاً ایمیل حساب Firebase Auth خود را وارد کنید.',
    };
  }
  if (!BASIC_EMAIL_REGEX.test(cleanEmail) || cleanEmail.length > 254) {
    return {
      ok: false,
      code: 'auth/invalid-email',
      usedDefaultContinueUrl: false,
      message: 'ساختار ایمیل واردشده معتبر نیست (auth/invalid-email).',
    };
  }

  const continueUrl = resolveSafeResetContinueUrl(origin);
  const actionCodeSettings = continueUrl
    ? { url: continueUrl, handleCodeInApp: false }
    : undefined;

  const mapResetFailure = (err) => {
    const code = String(err?.code || '').trim().toLowerCase();
    // Anti-enumeration: never confirm or deny whether an account exists
    if (code === 'auth/user-not-found') {
      return {
        ok: true,
        code: null,
        usedDefaultContinueUrl: false,
        message: PASSWORD_RESET_GENERIC_SUCCESS_MESSAGE,
      };
    }
    if (code === 'auth/invalid-email') {
      return {
        ok: false,
        code,
        usedDefaultContinueUrl: false,
        message: 'ساختار ایمیل واردشده معتبر نیست (auth/invalid-email).',
      };
    }
    if (code === 'auth/too-many-requests') {
      return {
        ok: false,
        code,
        usedDefaultContinueUrl: false,
        message: 'تعداد درخواست‌های بازیابی رمز بیش از حد مجاز بوده است. لطفاً چند دقیقه دیگر دوباره تلاش کنید (auth/too-many-requests).',
      };
    }
    if (code === 'auth/operation-not-allowed') {
      return {
        ok: false,
        code,
        usedDefaultContinueUrl: false,
        message: 'سرویس ایمیل/رمز عبور در Firebase Authentication فعال نیست (auth/operation-not-allowed). لطفاً در Firebase Console ← Authentication ← Sign-in method گزینه Email/Password را فعال کنید.',
      };
    }
    if (code === 'auth/network-request-failed') {
      return {
        ok: false,
        code,
        usedDefaultContinueUrl: false,
        message: 'ارتباط با سرویس Firebase برقرار نشد (auth/network-request-failed). اتصال اینترنت یا شبکه را بررسی کنید.',
      };
    }
    if (code === 'auth/unauthorized-continue-uri' || code === 'auth/invalid-continue-uri') {
      return {
        ok: false,
        code,
        usedDefaultContinueUrl: false,
        message: 'دامنه فعلی در فهرست Authorized Domains پروژه Firebase مجاز نیست. لطفاً دامنه را در Firebase Console ← Authentication ← Settings ← Authorized domains اضافه کنید.',
      };
    }
    return {
      ok: false,
      code: code || 'password_reset_failed',
      usedDefaultContinueUrl: false,
      message: 'در حال حاضر امکان ارسال لینک بازیابی وجود ندارد. لطفاً چند لحظه بعد دوباره تلاش کنید.',
    };
  };

  try {
    if (actionCodeSettings) {
      await sendPasswordResetEmailFn(authInstance, cleanEmail, actionCodeSettings);
    } else {
      await sendPasswordResetEmailFn(authInstance, cleanEmail);
    }
    return {
      ok: true,
      code: null,
      continueUrl: continueUrl || '',
      usedDefaultContinueUrl: false,
      message: PASSWORD_RESET_GENERIC_SUCCESS_MESSAGE,
    };
  } catch (err) {
    const code = String(err?.code || '').trim().toLowerCase();
    // Safe fallback if preview/dev domain is not yet added to Authorized Domains:
    // send using Firebase's default hosted actionDomain without redirect URL.
    if (
      actionCodeSettings &&
      (code === 'auth/unauthorized-continue-uri' || code === 'auth/invalid-continue-uri')
    ) {
      try {
        await sendPasswordResetEmailFn(authInstance, cleanEmail);
        return {
          ok: true,
          code: null,
          continueUrl: '',
          usedDefaultContinueUrl: true,
          message: PASSWORD_RESET_GENERIC_SUCCESS_MESSAGE,
        };
      } catch (fallbackErr) {
        return mapResetFailure(fallbackErr);
      }
    }
    return mapResetFailure(err);
  }
}

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

/**
 * Structured Firestore error handler surfacing auth context and operation path
 * so security rule denials are immediately diagnosable.
 */
export function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function unwrapFirestoreRestValue(value) {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('booleanValue' in value) return Boolean(value.booleanValue);
  if ('nullValue' in value) return null;
  if ('timestampValue' in value) {
    const iso = String(value.timestampValue);
    return {
      toDate: () => new Date(iso),
      seconds: Math.floor(Date.parse(iso) / 1000),
      nanoseconds: 0,
    };
  }
  if ('arrayValue' in value) {
    const arr = Array.isArray(value.arrayValue?.values) ? value.arrayValue.values : [];
    return arr.map(unwrapFirestoreRestValue);
  }
  if ('mapValue' in value) {
    const out = {};
    const fields = value.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = unwrapFirestoreRestValue(v);
    }
    return out;
  }
  return null;
}

/**
 * Reads a public Firestore document through the same-origin /v1 proxy.
 * Cloud Firestore still enforces 100% of firestore.rules; this only avoids
 * WebChannel long-polling stalls on buffered preview/reverse proxies.
 */
export async function fetchPublicFirestoreDocViaProxy(docPath, timeoutMs = 8000) {
  if (typeof window === 'undefined') {
    return { ok: false, reachable: false, status: 0, exists: false, data: null };
  }
  const cleanSegments = String(docPath || '')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    cleanSegments.length === 0 ||
    cleanSegments.length % 2 !== 0 ||
    cleanSegments.some((s) => !/^[a-zA-Z0-9_-]{1,128}$/.test(s))
  ) {
    return { ok: false, reachable: false, status: 400, exists: false, data: null };
  }

  const encodedPath = cleanSegments.map(encodeURIComponent).join('/');
  const url =
    `/v1/projects/${encodeURIComponent(firebaseConfig.projectId)}` +
    `/databases/${encodeURIComponent(firebaseConfig.firestoreDatabaseId)}` +
    `/documents/${encodedPath}`;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    });
    if (res.status === 404) {
      return { ok: true, reachable: true, status: 404, exists: false, data: null };
    }
    if (res.status === 403) {
      return { ok: false, reachable: true, status: 403, exists: false, data: null, permissionDenied: true };
    }
    if (!res.ok) {
      return { ok: false, reachable: res.status < 500, status: res.status, exists: false, data: null };
    }
    const json = await res.json().catch(() => null);
    const fields = json?.fields && typeof json.fields === 'object' ? json.fields : {};
    const data = {};
    for (const [k, v] of Object.entries(fields)) {
      data[k] = unwrapFirestoreRestValue(v);
    }
    return { ok: true, reachable: true, status: 200, exists: true, data };
  } catch {
    return { ok: false, reachable: false, status: 0, exists: false, data: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function isFirestoreOfflineError(error) {
  const code = String(error?.code || '').toLowerCase();
  const msg = String(error instanceof Error ? error.message : error || '').toLowerCase();
  return (
    code === 'unavailable' ||
    msg.includes('client is offline') ||
    msg.includes('could not reach cloud firestore') ||
    msg.includes('unavailable')
  );
}

/**
 * Verifies live Firestore connectivity on startup.
 */
export async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { ok: true, via: 'sdk' };
  } catch (error) {
    if (isFirestoreOfflineError(error)) {
      // Confirm via same-origin Firestore REST proxy before warning about config
      const probe = await fetchPublicFirestoreDocViaProxy('test/connection', 6000);
      if (probe.reachable) {
        return { ok: true, via: 'rest-proxy' };
      }
      console.error('Please check your Firebase configuration.');
    }
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Silent Anonymous Auth for guest customers placing orders (zero login prompt).
 */
export async function signInGuestAnonymously() {
  if (auth.currentUser?.isAnonymous) {
    return auth.currentUser;
  }
  const cred = await signInAnonymously(auth);
  return cred.user;
}

export async function signOutUser() {
  if (!auth.currentUser) return;
  try {
    await signOut(auth);
  } catch {
    // ignore sign-out errors
  }
}

/**
 * Forces Firestore to close any cached WebChannel stream (e.g., an unauthenticated
 * stream opened before admin login) and open a fresh connection carrying the current
 * admin session cookie.
 */
export async function resetFirestoreConnection() {
  try {
    await disableNetwork(db);
    await enableNetwork(db);
  } catch {
    // ignore transient network toggle errors
  }
}

// Run startup connectivity check cleanly in browser environments
if (typeof window !== 'undefined') {
  testConnection();
}
