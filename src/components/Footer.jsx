import { Link } from 'react-router-dom';
import { Instagram, MapPin, Phone, Clock, Mail } from 'lucide-react';
import { useStoreSettings } from '@/lib/useStoreSettings';
import { BRAND } from '@/lib/brand';
import TelegramIcon from '@/components/ui/TelegramIcon';

export default function Footer() {
  const s = useStoreSettings();
  const telegramChannelUrl = s.telegram_channel || BRAND.telegramChannel;

  return (
    <footer className="border-t border-border bg-card/40 mt-24">
      <div className="max-w-[1400px] mx-auto px-5 sm:px-6 py-14">
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-10">
          <div>
            <div className="font-display text-3xl mb-3">
              <span className="text-nova">NOVA</span><span className="text-sport">SPORT</span>
            </div>
            <p className="text-sm text-muted-foreground leading-relaxed max-w-xs">
              پوشاک ورزشی حرفه‌ای طراحی‌شده برای سرعت، قدرت و دقت. ساخته‌شده برای ورزشکارانی که به برترین‌ها بسنده نمی‌کنند.
            </p>
          </div>

          <div>
            <h4 className="font-mono-tech text-xs text-muted-foreground mb-4 tracking-widest">دسترسی سریع</h4>
            <ul className="space-y-2">
              <li><Link to="/" className="text-sm hover:text-nova transition-colors">خانه</Link></li>
              <li><Link to="/products" className="text-sm hover:text-nova transition-colors">کاتالوگ محصولات</Link></li>
              <li><Link to="/track" className="text-sm hover:text-nova transition-colors">پیگیری سفارش</Link></li>
              <li><Link to="/admin" className="text-sm hover:text-nova transition-colors">پنل مدیریت</Link></li>
            </ul>
          </div>

          <div>
            <h4 className="font-mono-tech text-xs text-muted-foreground mb-4 tracking-widest">اطلاعات و قوانین</h4>
            <ul className="space-y-2">
              <li><Link to="/about" className="text-sm hover:text-nova transition-colors">درباره ما</Link></li>
              <li><Link to="/contact" className="text-sm hover:text-nova transition-colors">تماس با ما</Link></li>
              <li><Link to="/policies#terms" className="text-sm text-muted-foreground hover:text-nova transition-colors">قوانین خرید و ثبت سفارش</Link></li>
              <li><Link to="/policies#payment" className="text-sm text-muted-foreground hover:text-nova transition-colors">پرداخت و ارسال</Link></li>
              <li><Link to="/policies#returns" className="text-sm text-muted-foreground hover:text-nova transition-colors">شرایط لغو و مرجوعی</Link></li>
              <li><Link to="/policies#complaints" className="text-sm text-muted-foreground hover:text-nova transition-colors">ثبت و رسیدگی به شکایات</Link></li>
              <li><Link to="/privacy" className="text-sm text-muted-foreground hover:text-nova transition-colors">حریم خصوصی</Link></li>
            </ul>
          </div>

          <div>
            <h4 className="font-mono-tech text-xs text-muted-foreground mb-4 tracking-widest">فروشگاه</h4>
            <ul className="space-y-3 text-sm text-muted-foreground">
              <li className="flex gap-2">
                <MapPin size={16} className="text-nova shrink-0 mt-0.5" />
                <span className="leading-relaxed">
                  {s.address}
                  {s.postal_code && (
                    <span className="block text-xs mt-1">
                      کد پستی: <span className="font-mono-tech" dir="ltr">{s.postal_code}</span>
                    </span>
                  )}
                </span>
              </li>
              <li className="flex gap-2">
                <Clock size={16} className="text-nova shrink-0 mt-0.5" />
                <span className="leading-relaxed">
                  {s.hours}
                  <span className="block text-xs mt-1">{s.closed_day}</span>
                </span>
              </li>
              <li className="flex gap-2">
                <Phone size={16} className="text-nova shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <a href={`tel:${s.phone}`} className="block font-mono-tech hover:text-nova" dir="ltr">{s.phone}</a>
                  {s.landline_phone && (
                    <a href={`tel:${s.landline_phone}`} className="block font-mono-tech text-xs hover:text-nova" dir="ltr">
                      ثابت: {s.landline_phone}
                    </a>
                  )}
                </div>
              </li>
              {s.support_email && (
                <li className="flex gap-2">
                  <Mail size={16} className="text-nova shrink-0 mt-0.5" />
                  <a href={`mailto:${s.support_email}`} className="font-mono-tech text-xs hover:text-nova break-all" dir="ltr">
                    {s.support_email}
                  </a>
                </li>
              )}
            </ul>

            {(s.instagram_url || telegramChannelUrl) && (
              <div className="flex flex-wrap items-center gap-3 mt-5">
                {s.instagram_url && (
                  <a href={s.instagram_url} target="_blank" rel="noreferrer" aria-label="اینستاگرام"
                    className="w-12 h-12 grid place-items-center border border-border hover:border-nova hover:text-nova transition-colors rounded">
                    <Instagram size={20} />
                  </a>
                )}
                {telegramChannelUrl && (
                  <a
                    href={telegramChannelUrl}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="عضویت در کانال تلگرام"
                    className="h-12 px-4 inline-flex items-center gap-2 border border-border hover:border-nova hover:text-nova transition-colors rounded text-xs font-bold"
                  >
                    <TelegramIcon size={19} className="text-nova shrink-0" />
                    <span>عضویت در کانال تلگرام</span>
                  </a>
                )}
              </div>
            )}
          </div>
        </div>

        <p className="mt-8 text-xs text-muted-foreground leading-relaxed">{s.online_note}</p>

        <div className="mt-6 pt-6 border-t border-border flex flex-col sm:flex-row justify-between gap-3 text-xs text-muted-foreground">
          <span>© ۱۴۰۵ {s.store_name} — تمامی حقوق محفوظ است.</span>
          <span className="text-muted-foreground/80">سرعت · قدرت · دقت</span>
        </div>
      </div>
    </footer>
  );
}