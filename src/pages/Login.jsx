import { useState, useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ShieldCheck,
  Lock,
  Mail,
  Eye,
  EyeOff,
  Loader2,
  ArrowRight,
  AlertTriangle,
  KeyRound,
  CheckCircle2,
} from 'lucide-react';
import { useAuth } from '@/lib/AuthContext';
import { requestAdminPasswordReset } from '@/lib/firebase';
import { safeReturnTo } from '@/lib/authReturnTo';
import { useSeo } from '@/lib/useSeo';

const RESET_COOLDOWN_SECONDS = 60;

export default function Login() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialMode = searchParams.get('mode') === 'forgot' ? 'forgot' : 'login';
  const returnedFromReset = searchParams.get('reset') === '1';

  useSeo({
    title: initialMode === 'forgot' ? 'بازیابی رمز عبور مدیر' : 'ورود مدیر فروشگاه',
    noindex: true,
  });

  const {
    isAuthenticated,
    firestoreAuthReady,
    isLoadingAuth,
    targetConfigError,
    sessionNotice,
    login,
  } = useAuth();
  const navigate = useNavigate();
  const resolvedReturn = searchParams.get('returnTo') ? safeReturnTo() : '/admin';
  const returnTo = resolvedReturn === '/' || resolvedReturn.startsWith('/login') ? '/admin' : resolvedReturn;

  const [mode, setMode] = useState(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [pendingUid, setPendingUid] = useState('');

  // Forgot-password state (never stores credentials, tokens, or secrets)
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [resetMessage, setResetMessage] = useState('');
  const [resetError, setResetError] = useState('');
  const [resetErrorCode, setResetErrorCode] = useState('');
  const [resetUsedDefaultDomain, setResetUsedDefaultDomain] = useState(false);
  const [resetCooldown, setResetCooldown] = useState(0);

  useEffect(() => {
    const urlMode = searchParams.get('mode') === 'forgot' ? 'forgot' : 'login';
    setMode(urlMode);
  }, [searchParams]);

  useEffect(() => {
    if (!isLoadingAuth && isAuthenticated && firestoreAuthReady) {
      navigate(returnTo, { replace: true });
    }
  }, [isLoadingAuth, isAuthenticated, firestoreAuthReady, navigate, returnTo]);

  useEffect(() => {
    if (resetCooldown <= 0) return undefined;
    const timer = setInterval(() => {
      setResetCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [resetCooldown]);

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setError('');
    setErrorCode('');
    setPendingUid('');
    setResetError('');
    setResetErrorCode('');
    const nextParams = new URLSearchParams(searchParams);
    if (nextMode === 'forgot') {
      nextParams.set('mode', 'forgot');
      nextParams.delete('reset');
    } else {
      nextParams.delete('mode');
      setResetMessage('');
      setResetUsedDefaultDomain(false);
    }
    setSearchParams(nextParams, { replace: true });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const cleanEmail = email.trim();
    if (submitting || !cleanEmail || !password) return;

    setSubmitting(true);
    setError('');
    setErrorCode('');
    setPendingUid('');
    try {
      const res = await login(cleanEmail, password);
      if (res.ok) {
        setPassword('');
        navigate(returnTo, { replace: true });
        return;
      }
      setError(res.message || 'ورود با حساب Firebase Auth مدیر ناموفق بود.');
      setErrorCode(res.code || '');
      if (res.pendingFirebaseUid) {
        setPendingUid(res.pendingFirebaseUid);
      }
    } catch {
      setError('ارتباط با سرویس احراز هویت برقرار نشد. لطفاً دوباره تلاش کنید.');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePasswordReset = async (e) => {
    e.preventDefault();
    const cleanEmail = email.trim();
    if (resetSubmitting || resetCooldown > 0 || !cleanEmail) return;

    setResetSubmitting(true);
    setResetError('');
    setResetErrorCode('');
    setResetMessage('');
    setResetUsedDefaultDomain(false);
    try {
      const res = await requestAdminPasswordReset(cleanEmail);
      if (res.ok) {
        setResetMessage(res.message);
        setResetUsedDefaultDomain(Boolean(res.usedDefaultContinueUrl));
        setResetCooldown(RESET_COOLDOWN_SECONDS);
        return;
      }
      setResetError(res.message || 'ارسال لینک بازیابی رمز عبور ناموفق بود.');
      setResetErrorCode(res.code || '');
    } catch {
      setResetError('در حال حاضر امکان ارسال لینک بازیابی وجود ندارد. لطفاً دوباره تلاش کنید.');
    } finally {
      setResetSubmitting(false);
    }
  };

  const isForgot = mode === 'forgot';

  return (
    <div className="min-h-screen bg-background text-ghost flex flex-col items-center justify-center px-4 py-12" dir="rtl">
      <div className="w-full max-w-md border border-border bg-card/50 backdrop-blur p-7 sm:p-8 space-y-6">
        <div className="text-center space-y-2.5">
          <Link to="/" className="font-display text-2xl inline-block select-none">
            <span className="text-nova">NOVA</span>
            <span className="text-sport">SPORT</span>
          </Link>

          <div className="w-14 h-14 mx-auto border border-nova/50 bg-nova/10 grid place-items-center text-nova">
            {isForgot ? <KeyRound size={26} /> : <ShieldCheck size={28} />}
          </div>

          <h1 className="font-fa-display text-2xl sm:text-3xl text-ghost">
            {isForgot ? 'بازیابی رمز عبور' : 'مدیریت NOVA SPORT'}
          </h1>

          <p className="text-sm font-bold text-nova">
            {isForgot
              ? 'ارسال لینک امن بازنشانی از طریق Firebase Auth'
              : 'ورود امن مدیر با حساب Firebase Auth'}
          </p>

          <p className="text-xs text-muted-foreground leading-relaxed">
            {isForgot ? (
              'ایمیل حساب مدیر موجود در Firebase Authentication را وارد کنید تا لینک تغییر رمز برای شما ارسال شود.'
            ) : (
              <>
                ایمیل و رمز عبور حساب مدیر ثبت‌شده در Firebase Authentication و کالکشن{' '}
                <span className="font-mono-tech text-nova" dir="ltr">admins</span> را وارد کنید.
              </>
            )}
          </p>
        </div>

        {!isForgot && returnedFromReset && !error && (
          <div className="border border-green-500/40 bg-green-500/10 px-3.5 py-2.5 text-xs text-green-300 leading-relaxed text-center flex items-center justify-center gap-2">
            <CheckCircle2 size={15} className="shrink-0" />
            <span>اگر رمز جدید را ثبت کرده‌اید، اکنون با همان ایمیل و رمز جدید وارد شوید.</span>
          </div>
        )}

        {!isForgot && sessionNotice && !error && (
          <div className="border border-nova/40 bg-nova/10 px-3.5 py-2.5 text-xs text-ghost leading-relaxed text-center">
            {sessionNotice}
          </div>
        )}

        {targetConfigError ? (
          <div className="border border-sport/50 bg-sport/10 p-4 space-y-2 text-center">
            <AlertTriangle size={22} className="mx-auto text-sport" />
            <p className="text-xs text-ghost font-bold">
              خطا در پیکربندی پروژه یا دیتابیس Firebase
            </p>
            <p className="text-[11px] text-sport leading-relaxed">
              {targetConfigError}
            </p>
          </div>
        ) : isForgot ? (
          <form onSubmit={handlePasswordReset} className="space-y-4">
            <div className="space-y-2">
              <label
                htmlFor="admin-reset-email"
                className="block text-xs font-bold text-ghost"
              >
                ایمیل حساب مدیر (Firebase Auth)
              </label>
              <div className="relative">
                <input
                  id="admin-reset-email"
                  type="email"
                  dir="ltr"
                  autoComplete="email"
                  autoFocus
                  value={email}
                  disabled={resetSubmitting}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (resetError) setResetError('');
                  }}
                  placeholder="admin@example.com"
                  className="w-full h-12 bg-background border border-border pl-10 pr-3.5 text-sm text-ghost text-left focus:border-nova focus:outline-none disabled:opacity-50"
                />
                <Mail
                  size={17}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                />
              </div>
            </div>

            {resetMessage && (
              <div className="border border-green-500/40 bg-green-500/10 px-3.5 py-3 text-xs text-green-200 leading-relaxed text-center space-y-2">
                <CheckCircle2 size={18} className="mx-auto text-green-400" />
                <p>{resetMessage}</p>
                {resetUsedDefaultDomain && (
                  <p className="text-[11px] text-amber-200/90 border-t border-green-500/20 pt-2">
                    توجه: لینک بازیابی با دامنه پیش‌فرض Firebase ارسال شد. برای بازگشت خودکار به این آدرس، دامنه فعلی را در Authorized Domains کنسول Firebase اضافه کنید.
                  </p>
                )}
              </div>
            )}

            {resetError && (
              <div className="border border-sport/50 bg-sport/10 px-3.5 py-2.5 text-xs text-sport leading-relaxed text-center space-y-1">
                <p>{resetError}</p>
                {resetErrorCode && (
                  <p className="font-mono-tech text-[10px] text-muted-foreground" dir="ltr">
                    code: {resetErrorCode}
                  </p>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={resetSubmitting || resetCooldown > 0 || !email.trim()}
              className="w-full h-12 bg-nova text-white font-bold text-sm flex items-center justify-center gap-2 clip-speed hover:bg-nova/90 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {resetSubmitting ? (
                <>
                  <Loader2 size={18} className="animate-spin" />
                  در حال ارسال لینک بازیابی…
                </>
              ) : resetCooldown > 0 ? (
                <>ارسال مجدد تا {resetCooldown} ثانیه دیگر</>
              ) : (
                <>
                  <Mail size={16} />
                  ارسال لینک بازیابی رمز عبور
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => switchMode('login')}
              className="w-full h-10 border border-border text-xs font-bold text-muted-foreground hover:border-nova hover:text-nova transition-colors flex items-center justify-center gap-1.5"
            >
              <ArrowRight size={14} /> بازگشت به فرم ورود
            </button>
          </form>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <label
                htmlFor="admin-login-email"
                className="block text-xs font-bold text-ghost"
              >
                ایمیل مدیر (Firebase Auth)
              </label>
              <div className="relative">
                <input
                  id="admin-login-email"
                  type="email"
                  dir="ltr"
                  autoComplete="email"
                  autoFocus
                  value={email}
                  disabled={submitting}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (error) setError('');
                  }}
                  placeholder="admin@example.com"
                  className="w-full h-12 bg-background border border-border pl-10 pr-3.5 text-sm text-ghost text-left focus:border-nova focus:outline-none disabled:opacity-50"
                />
                <Mail
                  size={17}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="admin-login-password"
                  className="block text-xs font-bold text-ghost"
                >
                  رمز عبور
                </label>
                <button
                  type="button"
                  onClick={() => switchMode('forgot')}
                  className="text-[11px] font-medium text-nova hover:underline focus:outline-none"
                >
                  رمز عبور را فراموش کرده‌اید؟
                </button>
              </div>
              <div className="relative">
                <input
                  id="admin-login-password"
                  type={showPassword ? 'text' : 'password'}
                  dir="ltr"
                  autoComplete="current-password"
                  value={password}
                  disabled={submitting}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError('');
                  }}
                  placeholder="••••••••"
                  className="w-full h-12 bg-background border border-border pl-11 pr-3.5 text-sm text-ghost text-left focus:border-nova focus:outline-none disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'مخفی کردن رمز' : 'نمایش رمز'}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-ghost p-1"
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>

            {error && (
              <div className="border border-sport/50 bg-sport/10 px-3.5 py-2.5 text-xs text-sport leading-relaxed text-center space-y-1.5">
                <p>{error}</p>
                {errorCode && (
                  <p className="font-mono-tech text-[10px] text-muted-foreground" dir="ltr">
                    code: {errorCode}
                  </p>
                )}
                {pendingUid && (
                  <p className="font-mono-tech text-[10px] text-nova select-all" dir="ltr">
                    admins/{pendingUid} → {'{ active: true, role: "admin" }'}
                  </p>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || isLoadingAuth || !email.trim() || !password}
              className="w-full h-12 bg-nova text-white font-bold text-sm flex items-center justify-center gap-2 clip-speed hover:bg-nova/90 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {submitting ? (
                <>
                  <Loader2 size={18} className="animate-spin" />
                  در حال احراز هویت Firebase Auth…
                </>
              ) : (
                <>
                  <Lock size={16} />
                  ورود به پنل مدیریت
                </>
              )}
            </button>
          </form>
        )}

        <div className="pt-3 border-t border-border text-center">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-nova transition-colors"
          >
            <ArrowRight size={14} /> بازگشت به فروشگاه
          </Link>
        </div>
      </div>
    </div>
  );
}
