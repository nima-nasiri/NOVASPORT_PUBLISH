import { Navigate, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/lib/AuthContext';

export default function AdminGuard({ children }) {
  const { isAuthenticated, firestoreAuthReady, isLoadingAuth } = useAuth();
  const location = useLocation();

  if (isLoadingAuth) {
    return (
      <div className="min-h-screen pt-24 flex flex-col items-center justify-center gap-3">
        <Loader2 size={28} className="animate-spin text-nova" />
        <p className="text-xs text-muted-foreground">در حال بررسی نشست Firebase Auth مدیریت…</p>
      </div>
    );
  }

  if (!isAuthenticated || !firestoreAuthReady) {
    const returnTo = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?returnTo=${returnTo}`} replace />;
  }

  return children;
}
