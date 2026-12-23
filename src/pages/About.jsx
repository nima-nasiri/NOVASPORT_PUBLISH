import { Link } from 'react-router-dom';
import { useSeo } from '@/lib/useSeo';
import { useStoreSettings } from '@/lib/useStoreSettings';
import { BRAND } from '@/lib/brand';
import TelegramIcon from '@/components/ui/TelegramIcon';
import { Zap, Shield, Ruler, ArrowLeft } from 'lucide-react';

const VALUES = [
  {
    icon: Zap,
    title: 'برای حرکت ساخته شده',
    text: 'هر قطعه برای تمرین واقعی انتخاب می‌شود: پارچه‌ای که با بدن کار کند، دوختی که در حرکت باز نشود و برشی که آزادی عمل بدهد.',
  },
  {
    icon: Shield,
    title: 'کیفیت بدون مصالحه',
    text: 'جنس پارچه، دوخت و فرم لباس پیش از عرضه بررسی می‌شود. اگر قطعه‌ای استانداردهای ما را نداشته باشد، وارد کاتالوگ نمی‌شود.',
  },
  {
    icon: Ruler,
    title: 'سایز درست، نه حدس',
    text: 'برای هر محصول جدول سایزبندی اختصاصی داریم و با «پیشنهاد هوشمند سایز» بر اساس اندازه‌های واقعی بدن شما، سایز مناسب پیشنهاد می‌شود.',
  },
];

export default function About() {
  const s = useStoreSettings();
  const telegramChannelUrl = s.telegram_channel || BRAND.telegramChannel;

  useSeo({
    title: 'درباره ما',
    description: 'داستان نوا اسپرت: پوشاک ورزشی حرفه‌ای برای ورزشکارانی که مرز سرعت و قدرت را جابه‌جا می‌کنند.',
  });

  return (
    <div className="max-w-[1400px] mx-auto px-5 sm:px-6 pt-28 pb-16">
      <div className="font-fa-display text-xs text-nova tracking-wide mb-4">درباره نوا اسپرت</div>
      <h1 className="font-fa-display text-4xl sm:text-6xl leading-tight mb-6 max-w-3xl">
        ما برای کسانی ساخته‌ایم که <span className="text-nova">حرکت</span> را متوقف نمی‌کنند.
      </h1>
      <p className="text-ghost/80 leading-relaxed max-w-2xl mb-14">
        NOVA SPORT یک فروشگاه تخصصی پوشاک ورزشی است. تمرکز ما روی یک چیز است: لباسی که هنگام تمرین
        اذیت نکند، فرم بدن را درست نشان دهد و سال‌ها دوام بیاورد. به‌جای کاتالوگ شلوغ، مجموعه‌ای
        گزیده از قطعاتی را عرضه می‌کنیم که خودمان پشت سرشان می‌ایستیم.
      </p>

      <div className="grid sm:grid-cols-3 gap-6 mb-16">
        {VALUES.map((v) => (
          <div key={v.title} className="border border-border bg-card/40 p-6">
            <v.icon size={22} className="text-nova mb-4" />
            <h2 className="font-fa-display text-lg mb-2">{v.title}</h2>
            <p className="text-sm text-muted-foreground leading-relaxed">{v.text}</p>
          </div>
        ))}
      </div>

      <div className="grid md:grid-cols-2 gap-10 border-t border-border pt-12">
        <div>
          <h2 className="font-fa-display text-2xl mb-4">فرآیند ثبت و تأیید سفارش</h2>
          <ol className="space-y-4 text-sm text-ghost/80">
            <li className="flex gap-3">
              <span className="font-mono-tech text-nova shrink-0">01</span>
              <span>محصول، رنگ و سایز مورد نظر را انتخاب می‌کنید و در صورت نیاز از «پیشنهاد هوشمند سایز» و جدول سایزبندی استفاده می‌کنید.</span>
            </li>
            <li className="flex gap-3">
              <span className="font-mono-tech text-nova shrink-0">02</span>
              <span>پیش از ثبت نهایی، خلاصه کامل سفارش (محصول، سایز، تعداد، قیمت و روش ارسال) را بررسی کرده و درخواست سفارش ثبت می‌کنید تا شماره سفارش دریافت شود.</span>
            </li>
            <li className="flex gap-3">
              <span className="font-mono-tech text-nova shrink-0">03</span>
              <span>موجودی کالا توسط مدیر فروشگاه بررسی و تأیید می‌شود؛ پس از تأیید موجودی، اطلاعات کارت جهت پرداخت کارت‌به‌کارت ارسال می‌شود و رسید واریز بارگذاری می‌گردد.</span>
            </li>
            <li className="flex gap-3">
              <span className="font-mono-tech text-nova shrink-0">04</span>
              <span>پس از تأیید دستی پرداخت، سفارش حداکثر ظرف ۲۴ ساعت کاری با پست یا تیپاکس ارسال شده و وضعیت آن در بخش پیگیری سفارش قابل مشاهده است.</span>
            </li>
          </ol>
        </div>

        <div className="border border-border bg-card/40 p-6 sm:p-8 flex flex-col justify-between gap-6">
          <div className="space-y-3">
            <h2 className="font-fa-display text-2xl">اطلاعات رسمی فروشگاه</h2>
            <div className="space-y-2 text-sm text-muted-foreground leading-relaxed">
              <p><strong className="text-ghost">نام فروشگاه:</strong> {s.store_name}</p>
              <p><strong className="text-ghost">نشانی حضوری:</strong> {s.address}</p>
              {s.postal_code && (
                <p>
                  <strong className="text-ghost">کد پستی:</strong>{' '}
                  <span className="font-mono-tech text-ghost" dir="ltr">{s.postal_code}</span>
                </p>
              )}
              <p>
                <strong className="text-ghost">تلفن همراه:</strong>{' '}
                <a href={`tel:${s.phone}`} className="font-mono-tech text-nova hover:underline" dir="ltr">{s.phone}</a>
              </p>
              {s.landline_phone && (
                <p>
                  <strong className="text-ghost">تلفن ثابت:</strong>{' '}
                  <a href={`tel:${s.landline_phone}`} className="font-mono-tech text-nova hover:underline" dir="ltr">{s.landline_phone}</a>
                </p>
              )}
              {s.support_email && (
                <p>
                  <strong className="text-ghost">ایمیل پشتیبانی:</strong>{' '}
                  <a href={`mailto:${s.support_email}`} className="font-mono-tech text-nova hover:underline" dir="ltr">{s.support_email}</a>
                </p>
              )}
              <p><strong className="text-ghost">ساعات کاری:</strong> {s.hours}</p>
              <p className="text-xs text-sport">{s.closed_day} — {s.online_note}</p>
              {s.instagram_url && (
                <p>
                  <strong className="text-ghost">اینستاگرام:</strong>{' '}
                  <a href={s.instagram_url} target="_blank" rel="noreferrer" className="font-mono-tech text-nova hover:underline" dir="ltr">
                    @{s.instagram_id}
                  </a>
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <a
              href={telegramChannelUrl}
              target="_blank"
              rel="noreferrer"
              className="h-12 px-5 grid place-items-center bg-nova text-white font-bold clip-speed hover:scale-[1.02] transition-transform"
            >
              <span className="flex items-center gap-2"><TelegramIcon size={17} /> عضویت در کانال تلگرام</span>
            </a>
            <Link to="/contact" className="h-12 px-5 grid place-items-center border border-border hover:border-nova hover:text-nova transition-colors font-bold">
              <span className="flex items-center gap-2">تماس با ما <ArrowLeft size={16} /></span>
            </Link>
            <Link to="/policies" className="h-12 px-5 grid place-items-center border border-border hover:border-nova hover:text-nova transition-colors font-bold">
              قوانین خرید و مرجوعی
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}