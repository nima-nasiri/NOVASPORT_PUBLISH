import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  HardDrive,
  RefreshCw,
} from 'lucide-react';
import { storageService } from '@/services/storage';

export default function MediaStoragePanel() {
  const [status, setStatus] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    setErrorMsg('');
    try {
      const s = await storageService.getStorageStatus();
      setStatus(s);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'خطا در دریافت وضعیت فضای ذخیره‌سازی.');
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const primaryProvider = status?.primaryProvider || status?.provider || 'cloudinary';
  const primaryReady = Boolean(status?.ready);
  const r2Info = status?.r2 || { enabled: false, active: false, optional: true, bucket: 'nova-sport-assets' };

  return (
    <div className="border border-border p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Cloud size={18} className="text-nova" />
          <h2 className="font-fa-display text-xl">ذخیره‌سازی تصاویر</h2>
        </div>
        <button
          type="button"
          onClick={loadStatus}
          disabled={loadingStatus}
          className="h-9 px-3 border border-border text-xs inline-flex items-center gap-1.5 hover:border-nova transition-colors disabled:opacity-50"
        >
          <RefreshCw size={13} className={loadingStatus ? 'animate-spin' : ''} />
          بروزرسانی وضعیت
        </button>
      </div>

      {loadingStatus ? (
        <div className="h-16 bg-card/60 animate-pulse" />
      ) : (
        <div className="grid sm:grid-cols-2 gap-3 text-xs">
          {/* Primary active provider: Cloudinary */}
          <div className="border border-green-500/40 p-4 bg-green-500/5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">
                ارائه‌دهنده اصلی (ACTIVE)
              </span>
              <span className="text-[11px] font-bold text-green-400 inline-flex items-center gap-1">
                <CheckCircle2 size={13} />
                {primaryReady ? 'فعال و متصل' : 'نیازمند بررسی کلیدها'}
              </span>
            </div>
            <div className="font-mono-tech text-sm font-bold" dir="ltr">
              {primaryProvider === 'r2' ? 'Cloudflare R2' : 'Cloudinary'}
            </div>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              تمام آپلودهای جدید، نمایش تصاویر و حذف امن محصولات به‌صورت پیش‌فرض روی Cloudinary انجام می‌شوند.
            </p>
          </div>

          {/* Optional / inactive adapter: Cloudflare R2 */}
          <div className="border border-border p-4 bg-background/40 space-y-1.5 opacity-85">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono-tech text-[10px] text-muted-foreground tracking-widest inline-flex items-center gap-1">
                <HardDrive size={11} />
                گزینه اختیاری (OPTIONAL)
              </span>
              <span className="text-[11px] font-bold text-muted-foreground">
                {r2Info.active ? 'فعال' : 'غیرفعال (اختیاری)'}
              </span>
            </div>
            <div className="font-mono-tech text-sm" dir="ltr">
              Cloudflare R2 ({r2Info.bucket || 'nova-sport-assets'})
            </div>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              مهاجرت متوقف شده و آداپتور R2 فقط برای آینده نگه‌داری شده است. نبود کلیدهای R2 هیچ خطایی در سایت یا پنل ایجاد نمی‌کند.
            </p>
          </div>
        </div>
      )}

      {!loadingStatus && primaryProvider === 'cloudinary' && !primaryReady && status?.issueMessageFa && (
        <div className="border border-sport/50 bg-sport/10 text-sport text-xs p-3 leading-relaxed">
          {status.issueMessageFa}
        </div>
      )}

      {errorMsg && (
        <div className="border border-sport/50 bg-sport/10 text-sport text-xs p-3">
          {errorMsg}
        </div>
      )}
    </div>
  );
}
