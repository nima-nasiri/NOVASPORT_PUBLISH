import React, { createContext, useState, useContext, useEffect, useCallback, useRef } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { adminAuthService } from '@/services/adminAuth';
import {
  auth,
  ensureAuthPersistence,
  verifyFirebaseTargetConfig,
  verifyAdminClientAuth,
  signInAdminWithEmailPassword,
  signOutUser,
  resetFirestoreConnection,
} from '@/lib/firebase';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState(null);
  const [adminRole, setAdminRole] = useState(null);
  const [expiresAt, setExpiresAt] = useState(null);
  const [actorLabel, setActorLabel] = useState('مدیر فروشگاه');
  const [firestoreAuthReady, setFirestoreAuthReady] = useState(false);
  const [firestoreAuthStatus, setFirestoreAuthStatus] = useState(null);
  const [firebaseUid, setFirebaseUid] = useState(null);
  const [pendingFirebaseUid, setPendingFirebaseUid] = useState(null);
  const [firebaseErrorCode, setFirebaseErrorCode] = useState(null);
  const [adminDocStatus, setAdminDocStatus] = useState(null);
  const [serverSessionSynced, setServerSessionSynced] = useState(false);
  const [sessionNotice, setSessionNotice] = useState('');
  const [targetConfigError, setTargetConfigError] = useState(() => {
    const check = verifyFirebaseTargetConfig();
    return check.ok ? '' : check.message;
  });

  const syncInFlightRef = useRef(false);
  const manualLoginInFlightRef = useRef(false);

  const clearAuthState = useCallback((status = null, notice = '') => {
    setIsAuthenticated(false);
    setFirebaseUser(null);
    setAdminRole(null);
    setExpiresAt(null);
    setActorLabel('مدیر فروشگاه');
    setFirestoreAuthReady(false);
    setFirestoreAuthStatus(status);
    setFirebaseUid(null);
    setPendingFirebaseUid(null);
    setFirebaseErrorCode(null);
    setAdminDocStatus(null);
    setServerSessionSynced(false);
    if (notice !== undefined) {
      setSessionNotice(notice);
    }
  }, []);

  const syncServerCookieForVerifiedUser = useCallback(async (idToken) => {
    if (!idToken) return { ok: false };
    const existing = await adminAuthService.fetchAdminSession();
    if (existing?.authenticated && existing.authMethod === 'firebase_client') {
      setExpiresAt(existing.expiresAt || null);
      setServerSessionSynced(true);
      return { ok: true, expiresAt: existing.expiresAt || null };
    }
    const exchanged = await adminAuthService.exchangeFirebaseIdTokenForSession(idToken);
    if (exchanged.ok) {
      setExpiresAt(exchanged.expiresAt || null);
      setServerSessionSynced(true);
      return exchanged;
    }
    setServerSessionSynced(false);
    return exchanged;
  }, []);

  const applyVerifiedAdmin = useCallback((verification, cookieExpiresAt = null) => {
    setIsAuthenticated(true);
    setFirebaseUser(verification.user || auth.currentUser || null);
    setAdminRole(verification.role || 'admin');
    setActorLabel(verification.email || 'مدیر فروشگاه');
    setFirestoreAuthReady(true);
    setFirestoreAuthStatus('ready');
    setFirebaseUid(verification.uid || null);
    setPendingFirebaseUid(null);
    setFirebaseErrorCode(null);
    setAdminDocStatus(200);
    if (cookieExpiresAt) {
      setExpiresAt(cookieExpiresAt);
    }
  }, []);

  const verifyCurrentClientSession = useCallback(
    async ({ forceRefreshToken = false, skipWaitForAuthReady = false } = {}) => {
      const targetCheck = verifyFirebaseTargetConfig();
      if (!targetCheck.ok) {
        setTargetConfigError(targetCheck.message);
        clearAuthState(targetCheck.code, targetCheck.message);
        return { ok: false, code: targetCheck.code, message: targetCheck.message };
      }
      setTargetConfigError('');

      const verification = await verifyAdminClientAuth({
        forceRefreshToken,
        skipWaitForAuthReady,
      });

      if (!verification.ok) {
        setIsAuthenticated(false);
        setFirebaseUser(null);
        setAdminRole(null);
        setFirestoreAuthReady(false);
        setFirestoreAuthStatus(verification.status || 'unauthenticated');
        setFirebaseUid(null);
        setPendingFirebaseUid(verification.uid || null);
        setFirebaseErrorCode(verification.code || null);
        setAdminDocStatus(verification.adminDocStatus ?? null);
        setServerSessionSynced(false);
        return verification;
      }

      const syncRes = await syncServerCookieForVerifiedUser(verification.idToken);
      applyVerifiedAdmin(verification, syncRes?.expiresAt || null);
      return verification;
    },
    [applyVerifiedAdmin, clearAuthState, syncServerCookieForVerifiedUser]
  );

  // Restore real persisted Firebase Client Auth session via onAuthStateChanged.
  // NEVER destroys an active Firebase Auth session on refresh!
  useEffect(() => {
    let active = true;
    adminAuthService.clearLegacyClientSessionStorage();

    void (async () => {
      await ensureAuthPersistence();
      const targetCheck = verifyFirebaseTargetConfig();
      if (!targetCheck.ok) {
        if (!active) return;
        setTargetConfigError(targetCheck.message);
        clearAuthState(targetCheck.code, targetCheck.message);
        setIsLoadingAuth(false);
        return;
      }
      setTargetConfigError('');
    })();

    const unsubscribe = onAuthStateChanged(
      auth,
      async (user) => {
        if (!active) return;
        if (manualLoginInFlightRef.current) {
          return;
        }
        if (syncInFlightRef.current) {
          return;
        }
        syncInFlightRef.current = true;
        try {
          if (!user || user.isAnonymous) {
            clearAuthState('requires_client_auth');
            return;
          }
          await verifyCurrentClientSession({
            forceRefreshToken: false,
            skipWaitForAuthReady: true,
          });
        } finally {
          syncInFlightRef.current = false;
          if (active) setIsLoadingAuth(false);
        }
      },
      () => {
        if (!active) return;
        clearAuthState('error');
        setIsLoadingAuth(false);
      }
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [clearAuthState, verifyCurrentClientSession]);

  // Listen for server session expiry events (e.g., HttpOnly cookie expired during Cloudinary/Telegram call).
  // Re-sync using the live Firebase Client Auth token if still valid; otherwise require re-login.
  useEffect(() => {
    const onExpired = async (ev) => {
      if (auth.currentUser && !auth.currentUser.isAnonymous) {
        const recheck = await verifyCurrentClientSession({
          forceRefreshToken: true,
          skipWaitForAuthReady: true,
        });
        if (recheck.ok) return;
      }
      clearAuthState(
        'requires_client_auth',
        ev?.detail?.message || 'نشست مدیریت منقضی شده است. لطفاً با ایمیل و رمز مدیر دوباره وارد شوید.'
      );
      await resetFirestoreConnection();
    };
    window.addEventListener('nova:admin-session-expired', onExpired);
    return () => window.removeEventListener('nova:admin-session-expired', onExpired);
  }, [clearAuthState, verifyCurrentClientSession]);

  const refreshSession = useCallback(async () => {
    setIsLoadingAuth(true);
    try {
      const res = await verifyCurrentClientSession({
        forceRefreshToken: true,
        skipWaitForAuthReady: false,
      });
      return {
        authenticated: Boolean(res?.ok),
        firestoreAuthReady: Boolean(res?.ok),
        firestoreAuthStatus: res?.status || null,
        firebaseUid: res?.ok ? res.uid : null,
        pendingFirebaseUid: !res?.ok ? res?.uid || null : null,
        firebaseErrorCode: res?.code || null,
        adminDocStatus: res?.adminDocStatus ?? null,
        adminRole: res?.role || null,
        message: res?.message || '',
      };
    } finally {
      setIsLoadingAuth(false);
    }
  }, [verifyCurrentClientSession]);

  const login = useCallback(
    async (email, password) => {
      setSessionNotice('');
      manualLoginInFlightRef.current = true;
      try {
        const verification = await signInAdminWithEmailPassword(email, password);
        if (!verification.ok) {
          setIsAuthenticated(false);
          setFirebaseUser(null);
          setAdminRole(null);
          setFirestoreAuthReady(false);
          setFirestoreAuthStatus(verification.status || 'unauthenticated');
          setFirebaseUid(null);
          setPendingFirebaseUid(verification.pendingFirebaseUid || null);
          setFirebaseErrorCode(verification.code || null);
          setAdminDocStatus(verification.adminDocStatus ?? null);
          setServerSessionSynced(false);
          return verification;
        }

        const exchange = await adminAuthService.exchangeFirebaseIdTokenForSession(verification.idToken);
        if (!exchange.ok) {
          await signOutUser();
          await resetFirestoreConnection();
          clearAuthState('error');
          setFirebaseErrorCode(exchange.error || 'firebase_session_failed');
          return {
            ok: false,
            code: exchange.error || 'firebase_session_failed',
            message: exchange.message || 'همگام‌سازی نشست امن سرور با توکن Firebase Auth ناموفق بود.',
          };
        }

        setServerSessionSynced(true);
        applyVerifiedAdmin(verification, exchange.expiresAt || null);
        return {
          ok: true,
          authenticated: true,
          uid: verification.uid,
          firebaseUid: verification.uid,
          email: verification.email,
          role: verification.role,
          expiresAt: exchange.expiresAt || null,
          firestoreAuthReady: true,
          firestoreAuthStatus: 'ready',
          adminDocStatus: 200,
        };
      } finally {
        manualLoginInFlightRef.current = false;
      }
    },
    [applyVerifiedAdmin, clearAuthState]
  );

  const logout = useCallback(async () => {
    await adminAuthService.logoutAdmin();
    await signOutUser();
    await resetFirestoreConnection();
    clearAuthState(null, '');
  }, [clearAuthState]);

  const verifyFreshAdminAuth = useCallback(
    () => verifyAdminClientAuth({ forceRefreshToken: true, skipWaitForAuthReady: false }),
    []
  );

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated,
        isAdmin: isAuthenticated,
        isLoadingAuth,
        configured: !targetConfigError,
        targetConfigError,
        firebaseUser,
        adminRole,
        expiresAt,
        actorLabel,
        firestoreAuthReady,
        firestoreAuthStatus,
        firebaseUid,
        pendingFirebaseUid,
        firebaseErrorCode,
        adminDocStatus,
        serverSessionSynced,
        sessionNotice,
        login,
        logout,
        refreshSession,
        verifyFreshAdminAuth,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
};
