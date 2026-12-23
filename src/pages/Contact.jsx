import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Instagram, Phone, MapPin, Clock, AlertTriangle, RefreshCw, Copy, Check, ShieldCheck, Mail } from 'lucide-react';
import { useStoreSettingsState } from '@/lib/useStoreSettings';
import { BRAND } from '@/lib/brand';
import { useSeo } from '@/lib/useSeo';
import TelegramIcon from '@/components/ui/TelegramIcon';

export default function Contact() {
  const [form, setForm] = useState({ name: '', phone: '', message: '' });
  const [copied, setCopied] = useState(false);
  const { settings: s, error, reload } = useStoreSettingsState();

  useSeo({
    title: 'تماس با ما',
    description: `آدرس، ساعات کاری و راه‌های ارتباط با فروشگاه ${s.store_name}.`,
  });

  const telegramChannelUrl = s.telegram_channel || BRAND.telegramChannel;
  const text = `سلام ${s.store_name}\n\nنام: ${form.name}\nتماس: ${form.phone}\n\n${form.message}`;
  const valid = Boolean(form.name.trim() && form.message.trim());

  const handleCopyMessage = async () => {
    if (!valid || !navigator?.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // clipboard blocked silently
    }
  };

  return (
    <div className="max-w-[1400px] mx-auto px-5 sm:px-6 pt-28 pb-16">
      <div className="font-fa-display text-xs text-nova tracking-wide mb-4">ارتباط با ما</div>
      <h1 className="font-fa-display text-4xl sm:text-5xl mb-4">تماس با ما</h1>
      <p className="text-ghost/80 leading-relaxed max-w-2xl mb-8">
        برای انتخاب سایز، بررسی موجودی، هماهنگی ارسال یا پیگیری سفارش با ما در تماس باشید.
      </p>

      {error && (
        <div className="mb-8 border border-sport/60 bg-card/60 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-ghost">
            <AlertTriangle size={16} className="text-sport shrink-0" />
            <span>بارگذاری آخرین تنظیمات از سرور با خطا مواجه شد؛ اطلاعات پیش‌فرض نمایش داده می‌شود.</span>
          </div>
          <button
            onClick={reload}
            className="h-9 px-3 border border-nova text-nova text-xs font-bold inline-flex items-center gap-1.5"
          >
            <RefreshCw size={13} /> تلاش مجدد
          </button>
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-10">
        <div className="space-y-4">
          <div className="border border-border bg-card/40 p-5">
            <div className="flex items-center gap-2 mb-3">
              <MapPin size={16} className="text-nova" />
              <span className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">آدرس فروشگاه</span>
            </div>
            <p className="text-sm leading-relaxed">{s.address}</p>
            {s.postal_code && (
              <p className="text-xs text-muted-foreground mt-2">
                کد پستی: <span className="font-mono-tech text-ghost" dir="ltr">{s.postal_code}</span>
              </p>
            )}
          </div>

          <div className="border border-border bg-card/40 p-5">
            <div className="flex items-center gap-2 mb-3">
              <Clock size={16} className="text-nova" />
              <span className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">ساعات کاری</span>
            </div>
            <p className="text-sm leading-relaxed">{s.hours}</p>
            <p className="text-xs text-sport mt-2">{s.closed_day}</p>
            <p className="text-xs text-muted-foreground mt-2 leading-relaxed">{s.online_note}</p>
            {s.support_note && (
              <p className="text-xs text-muted-foreground mt-2 leading-relaxed">{s.support_note}</p>
            )}
          </div>

          {telegramChannelUrl && (
            <a href={telegramChannelUrl} target="_blank" rel="noreferrer"
              className="flex items-center gap-4 border border-nova/50 bg-card/40 p-5 hover:border-nova transition-colors group">
              <span className="w-12 h-12 grid place-items-center border border-nova/40 text-nova group-hover:bg-nova/10 transition-colors">
                <TelegramIcon size={22} />
              </span>
              <span className="flex-1 min-w-0">
                <span className="block font-bold">کانال تلگرام ما</span>
                <span className="block text-xs text-muted-foreground mt-0.5">
                  عضویت در کانال تلگرام و دنبال کردن NOVA SPORT
                </span>
              </span>
            </a>
          )}

          {s.instagram_url && (
            <a href={s.instagram_url} target="_blank" rel="noreferrer"
              className="flex items-center gap-4 border border-border bg-card/40 p-5 hover:border-nova transition-colors group">
              <span className="w-12 h-12 grid place-items-center border border-border group-hover:border-nova group-hover:text-nova transition-colors">
                <Instagram size={22} />
              </span>
              <span className="flex-1">
                <span className="block font-bold">اینستاگرام</span>
                <span className="block font-mono-tech text-xs text-muted-foreground mt-0.5" dir="ltr">@{s.instagram_id}</span>
              </span>
            </a>
          )}

          {s.phone && (
            <a href={`tel:${s.phone}`} className="flex items-center gap-4 border border-border bg-card/40 p-5 hover:border-nova transition-colors">
              <span className="w-12 h-12 grid place-items-center border border-border">
                <Phone size={22} />
              </span>
              <span className="flex-1">
                <span className="block font-bold">تلفن همراه فروشگاه</span>
                <span className="block font-mono-tech text-xs text-muted-foreground mt-0.5" dir="ltr">{s.phone}</span>
              </span>
            </a>
          )}
          {s.landline_phone && (
            <a href={`tel:${s.landline_phone}`} className="flex items-center gap-4 border border-border bg-card/40 p-5 hover:border-nova transition-colors">
              <span className="w-12 h-12 grid place-items-center border border-border">
                <Phone size={22} />
              </span>
              <span className="flex-1">
                <span className="block font-bold">تلفن ثابت فروشگاه</span>
                <span className="block font-mono-tech text-xs text-muted-foreground mt-0.5" dir="ltr">{s.landline_phone}</span>
              </span>
            </a>
          )}
          {s.support_email && (
            <a href={`mailto:${s.support_email}`} className="flex items-center gap-4 border border-border bg-card/40 p-5 hover:border-nova transition-colors">
              <span className="w-12 h-12 grid place-items-center border border-border">
                <Mail size={22} />
              </span>
              <span className="flex-1 min-w-0">
                <span className="block font-bold">ایمیل پشتیبانی</span>
                <span className="block font-mono-tech text-xs text-muted-foreground mt-0.5 truncate" dir="ltr">{s.support_email}</span>
              </span>
            </a>
          )}
          <div className="border border-border bg-card/40 p-5 space-y-3">
            <div className="flex items-center gap-2">
              <ShieldCheck size={16} className="text-nova" />
              <span className="font-fa-display text-sm text-ghost">پیگیری سفارش، مرجوعی و ثبت شکایت</span>
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              در صورت بروز هرگونه مشکل در سفارش، مغایرت کالا، ایراد ظاهری یا درخواست لغو و انصراف قانونی، لطفاً شماره سفارش خود را هنگام تماس تلفنی با شماره{' '}
              <a href={`tel:${s.phone}`} className="font-mono-tech text-nova hover:underline" dir="ltr">{s.phone}</a>{' '}
              یا ارسال پیام در اینستاگرام (<span className="font-mono-tech" dir="ltr">@{s.instagram_id}</span>) اعلام کنید. پاسخگویی و رسیدگی در ساعات کاری فروشگاه انجام می‌شود.
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Link to="/track" className="h-9 px-3 border border-border hover:border-nova hover:text-nova text-xs font-bold inline-flex items-center transition-colors">
                پیگیری وضعیت سفارش
              </Link>
              <Link to="/policies#returns" className="h-9 px-3 border border-border hover:border-nova hover:text-nova text-xs font-bold inline-flex items-center transition-colors">
                شرایط لغو و مرجوعی
              </Link>
              <Link to="/policies#complaints" className="h-9 px-3 border border-border hover:border-nova hover:text-nova text-xs font-bold inline-flex items-center transition-colors">
                فرآیند رسیدگی به شکایات
              </Link>
            </div>
          </div>
        </div>

        <div className="border border-border bg-card/40 p-6 sm:p-8 flex flex-col justify-between">
          <div>
            <h2 className="font-fa-display text-xl mb-1">دنبال کردن NOVA SPORT در تلگرام</h2>
            <p className="text-xs text-muted-foreground mb-5 leading-relaxed">
              جدیدترین مدل‌ها، شارژ سایزها و اطلاعیه‌های فروشگاه در کانال رسمی تلگرام NOVA SPORT منتشر می‌شود. همچنین می‌توانید متن پیام خود را اینجا آماده و کپی کنید.
            </p>

            {telegramChannelUrl && (
              <a
                href={telegramChannelUrl}
                target="_blank"
                rel="noreferrer"
                className="mb-6 w-full h-14 grid place-items-center bg-nova text-white font-bold clip-speed hover:scale-[1.02] transition-transform"
              >
                <span className="flex items-center gap-2">
                  <TelegramIcon size={19} /> عضویت در کانال تلگرام NOVA SPORT
                </span>
              </a>
            )}

            <div className="space-y-4 border-t border-border pt-5">
              <div>
                <label className="text-xs text-muted-foreground font-bold">نام و نام خانوادگی</label>
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="نام و نام خانوادگی"
                  className="w-full mt-2 h-12 bg-background border border-border px-3 text-sm focus:border-nova focus:outline-none" />
              </div>
              <div>
                <label className="text-xs text-muted-foreground font-bold">شماره تماس</label>
                <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  type="tel" placeholder="09xxxxxxxxx"
                  className="w-full mt-2 h-12 bg-background border border-border px-3 text-sm focus:border-nova focus:outline-none" />
              </div>
              <div>
                <label className="text-xs text-muted-foreground font-bold">متن پیام</label>
                <textarea value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })}
                  rows={4} placeholder="سوال یا درخواست خود را بنویسید"
                  className="w-full mt-2 bg-background border border-border px-3 py-2.5 text-sm focus:border-nova focus:outline-none resize-none" />
              </div>
            </div>
          </div>

          <div className="mt-6 space-y-2">
            <button
              type="button"
              onClick={handleCopyMessage}
              disabled={!valid}
              className={`w-full h-12 grid place-items-center border font-bold text-sm transition-colors ${
                valid
                  ? 'border-nova text-nova hover:bg-nova/10'
                  : 'border-border bg-secondary text-muted-foreground cursor-not-allowed'
              }`}
            >
              <span className="flex items-center gap-2">
                {copied ? <Check size={17} /> : <Copy size={17} />}
                {copied ? 'متن پیام کپی شد' : 'کپی متن پیام برای ارسال'}
              </span>
            </button>
            {!valid && (
              <p className="text-[11px] text-muted-foreground text-center">
                برای کپی متن پیام، نام و متن پیام را وارد کنید.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}