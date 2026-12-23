import { Link } from 'react-router-dom';
import { useSeo } from '@/lib/useSeo';
import { useStoreSettings } from '@/lib/useStoreSettings';
import { ShieldCheck, Lock, Database, UserCheck } from 'lucide-react';

const BLOCKS = [
  {
    icon: Database,
    title: 'چه اطلاعاتی جمع‌آوری می‌شود',
    items: [
      'نام و نام خانوادگی، شماره تماس، آدرس و کد پستی ۱۰ رقمی، صرفاً برای ثبت سفارش و ارسال مرسوله با پست یا تیپاکس.',
      'اندازه‌های بدنی (مثل دور کمر، دور باسن و قد داخل پا) فقط زمانی که خودتان در «پیشنهاد هوشمند سایز» یا فرم سفارش وارد می‌کنید.',
      'اطلاعات سفارش شامل نام کالا، رنگ، سایز، تعداد، مبلغ، روش ارسال و رسید پرداخت ارسالی برای تأیید تراکنش.',
      'فروشگاه هیچ‌گونه رمز عبور بانکی، رمز دوم یا اطلاعات کامل کارت بانکی مشتری را جمع‌آوری یا ذخیره نمی‌کند.',
    ],
  },
  {
    icon: ShieldCheck,
    title: 'هدف از استفاده از اطلاعات',
    items: [
      'بررسی موجودی، صدور شماره سفارش، تأیید دستی پرداخت و هماهنگی ارسال سفارش.',
      'پیشنهاد سایز مناسب جهت کاهش خطای انتخاب سایز.',
      'اطلاع‌رسانی وضعیت سفارش، ارائه کد رهگیری حمل و پاسخ به درخواست‌ها یا شکایات مشتری.',
    ],
  },
  {
    icon: Lock,
    title: 'دسترسی و امنیت اطلاعات',
    items: [
      'اطلاعات هویتی و نشانی سفارش فقط برای مدیر مجاز فروشگاه قابل دسترسی است.',
      'بخش «پیگیری سفارش» تنها پس از تطابق شماره سفارش و شماره تماس نمایش داده می‌شود و اطلاعات حساس مشتری در نشانی‌های عمومی افشا نمی‌شود.',
      'ارتباطات پرداخت و رسید از طریق کانال رسمی ربات تلگرام فروشگاه و تحت کنترل دسترسی مدیریت پردازش می‌گردد.',
      'اطلاعات مشتریان به هیچ شخص یا شرکت ثالثی فروخته یا برای تبلیغات واگذار نمی‌شود؛ تنها اطلاعات ضروری ارسال در اختیار شرکت حمل (پست یا تیپاکس) قرار می‌گیرد.',
    ],
  },
  {
    icon: UserCheck,
    title: 'مدت نگهداری و حقوق مشتری',
    items: [
      'اطلاعات سفارش صرفاً تا زمان تکمیل فرآیند ارسال، رسیدگی به حقوق قانونی مرجوعی و الزامات نگهداری سوابق سفارش حفظ می‌شود.',
      'مشتری حق دارد درباره اطلاعات ثبت‌شده خود سوال بپرسد و درخواست اصلاح اطلاعات نادرست یا حذف داده‌های غیرضروری را ثبت کند.',
      'برای ارسال درخواست‌های مرتبط با حریم خصوصی می‌توانید با شماره تماس فروشگاه یا از طریق صفحه تماس با ما اقدام کنید.',
    ],
  },
];

export default function Privacy() {
  const s = useStoreSettings();

  useSeo({
    title: 'حریم خصوصی',
    description: `نحوه جمع‌آوری، حفاظت و نگهداری اطلاعات مشتریان در فروشگاه ${s.store_name}.`,
  });

  return (
    <div className="max-w-[1400px] mx-auto px-5 sm:px-6 pt-28 pb-16">
      <div className="font-fa-display text-xs text-nova tracking-wide mb-4">حفاظت از اطلاعات مشتریان</div>
      <h1 className="font-fa-display text-4xl sm:text-5xl mb-4">حریم خصوصی</h1>
      <p className="text-ghost/80 leading-relaxed max-w-2xl mb-12">
        در فروشگاه {s.store_name} فقط اطلاعاتی را دریافت می‌کنیم که برای ثبت سفارش، پیشنهاد سایز و ارسال مرسوله ضروری است. هیچ داده‌ای برای تبلیغات، ردیابی تجاری یا فروش جمع‌آوری نمی‌شود.
      </p>

      <div className="grid md:grid-cols-2 gap-6">
        {BLOCKS.map((b) => (
          <section key={b.title} className="border border-border bg-card/40 p-6">
            <div className="flex items-center gap-3 mb-4">
              <b.icon size={20} className="text-nova shrink-0" />
              <h2 className="font-fa-display text-lg">{b.title}</h2>
            </div>
            <ul className="space-y-3">
              {b.items.map((t) => (
                <li key={t} className="flex gap-2.5 text-sm text-muted-foreground leading-relaxed">
                  <span className="w-1.5 h-1.5 bg-nova rounded-full shrink-0 mt-2" />
                  <span>{t}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <div className="mt-8 border border-border bg-card/40 p-6 text-sm text-muted-foreground leading-relaxed space-y-2">
        <p><strong className="text-ghost">مسئول پاسخگویی درباره حریم خصوصی:</strong> فروشگاه {s.store_name}</p>
        <p><strong className="text-ghost">نشانی:</strong> {s.address}</p>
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
      </div>

      <div className="mt-10 border border-border bg-card/40 p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <p className="text-sm text-muted-foreground">برای هر پرسش درباره داده‌های شخصی یا درخواست حذف اطلاعات با ما در تماس باشید.</p>
        <div className="flex flex-wrap gap-3">
          <Link to="/policies" className="h-11 px-5 grid place-items-center border border-border hover:border-nova hover:text-nova transition-colors font-bold text-sm">
            قوانین خرید و مرجوعی
          </Link>
          <Link to="/contact" className="h-11 px-5 grid place-items-center bg-nova text-white font-bold hover:scale-[1.02] transition-transform text-sm">
            تماس با ما
          </Link>
        </div>
      </div>
    </div>
  );
}