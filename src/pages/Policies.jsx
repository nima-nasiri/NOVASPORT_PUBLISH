import { Link } from 'react-router-dom';
import { useSeo } from '@/lib/useSeo';
import { useStoreSettingsState } from '@/lib/useStoreSettings';
import { BRAND, formatPrice } from '@/lib/brand';
import {
  Package,
  RefreshCw,
  CreditCard,
  ShieldCheck,
  AlertTriangle,
  FileText,
  MessageSquareWarning,
  Clock,
} from 'lucide-react';

function splitParagraphs(text) {
  return String(text || '')
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export default function Policies() {
  const { settings: s, error, reload } = useStoreSettingsState();
  const telegramChannelUrl = s.telegram_channel || BRAND.telegramChannel;

  useSeo({
    title: 'قوانین خرید، پرداخت، ارسال و مرجوعی',
    description: `شرایط ثبت سفارش، پرداخت کارت‌به‌کارت با تأیید مدیر، ارسال با پست و تیپاکس، حق انصراف قانونی ۷ روزه و مرجوعی در فروشگاه ${s.store_name}.`,
  });

  const termsItems = [
    'پیش از ثبت نهایی درخواست سفارش، تمامی جزئیات شامل نام محصول، سایز، رنگ، تعداد، قیمت واحد، جمع کل، روش ارسال و هزینه‌های قابل محاسبه به مشتری نمایش داده می‌شود.',
    'پس از ثبت درخواست، یک شماره سفارش یکتا صادر می‌شود و وضعیت آن از طریق بخش «پیگیری سفارش» با شماره سفارش و شماره تماس قابل مشاهده است.',
    'موجودی محصولات پس از ثبت درخواست توسط مدیر فروشگاه بررسی و تأیید می‌شود. پیش از تأیید موجودی، هیچ مبلغی نباید واریز شود.',
    `مدت اعتبار رزرو سفارش پس از تأیید موجودی، ${s.reservation_minutes || 60} دقیقه است (مگر آنکه هماهنگی دیگری با مشتری انجام شود).`,
    'ثبت سفارش به معنای مطالعه و پذیرش قوانین خرید، شرایط ارسال، پرداخت، مرجوعی و سیاست حریم خصوصی فروشگاه است.',
  ];

  const paymentItems = [
    ...splitParagraphs(s.payment_note),
    'اطلاعات حساب بانکی / شماره کارت تنها پس از تأیید موجودی توسط مدیر فروشگاه و از طریق کانال رسمی ارتباط سفارش (ربات تلگرام فروشگاه) در اختیار مشتری قرار می‌گیرد.',
    'پس از واریز مبلغ، مشتری تصویر رسید پرداخت را ارسال یا بارگذاری می‌کند و پرداخت به‌صورت دستی توسط مدیر فروشگاه بررسی و تأیید می‌شود.',
    'فروشگاه در حال حاضر از درگاه پرداخت بانکی یا پرداخت در محل استفاده نمی‌کند و هیچ کارمزد پنهانی به مبلغ نهایی سفارش افزوده نمی‌شود.',
  ];

  const shippingItems = [
    ...splitParagraphs(s.shipping_note),
    s.post_cost > 0
      ? `هزینه ارسال با پست جمهوری اسلامی ایران: ${formatPrice(s.post_cost)}`
      : 'ارسال با پست جمهوری اسلامی ایران: هزینه ارسال بر عهده مشتری است و مبلغ دقیق آن پیش از پرداخت نهایی اعلام می‌شود.',
    s.tipax_cost > 0
      ? `هزینه ارسال با تیپاکس: ${formatPrice(s.tipax_cost)}`
      : 'ارسال با تیپاکس: هزینه ارسال بر عهده مشتری است و مبلغ دقیق آن بر اساس مقصد و تعرفه شرکت تیپاکس محاسبه می‌شود.',
    ...(s.free_shipping_threshold > 0
      ? [`ارسال رایگان برای سفارش‌های بالای ${formatPrice(s.free_shipping_threshold)}`]
      : []),
    'پس از تحویل مرسوله به پست یا تیپاکس، کد رهگیری پستی/حمل در بخش پیگیری سفارش ثبت می‌گردد.',
  ];

  const returnItems = [
    'حق انصراف قانونی (ماده ۳۷ قانون تجارت الکترونیکی): مشتری در خرید غیرحضوری از تاریخ تسلیم کالا به مصرف‌کننده، حداقل ۷ روز کاری مهلت برای انصراف از خرید دارد؛ بدون تحمیل جریمه و بدون نیاز به ارائه دلیل. تنها هزینه قابل تحمیل به مصرف‌کننده در صورت اعمال حق انصراف، هزینه بازپس‌فرستادن کالا است.',
    'مبدأ قانونی محاسبه مهلت انصراف: مبنای محاسبه حداقل ۷ روز کاری، تاریخ تحویل (تسلیم) واقعی کالا به مشتری مطابق رسید پستی/تیپاکس است؛ نه تاریخ ثبت سفارش یا تاریخ ارسال.',
    'استثناهای قانونی حق انصراف (ماده ۳۸ قانون تجارت الکترونیکی و آیین‌نامه اجرایی آن): حق انصراف شامل مواردی که قانون مستثنی کرده نمی‌شود؛ از جمله کالاهایی که به‌علت ماهیتشان امکان بازگرداندن ندارند یا به سرعت فاسد می‌شوند، کالاهای ساخته‌شده مطابق مشخصات سفارشی مصرف‌کننده، و کالاهای بهداشتی/مصرفی یا دارای پلمپ که پس از تحویل باز یا استفاده شده باشند. کالاهای بازگشتی در چارچوب حق انصراف باید استفاده‌نشده، شسته‌نشده و همراه با برچسب و بسته‌بندی سالم باشند.',
    'لغو سفارش پیش از ارسال: مشتری می‌تواند پیش از تحویل مرسوله به شرکت حمل (پست یا تیپاکس)، از طریق تلفن فروشگاه درخواست لغو سفارش دهد. در صورت واریز وجه، مبلغ کامل بدون کسر جریمه به حساب مبدأ مسترد می‌شود.',
    'مرجوعی کالای معیوب یا مغایر با سفارش: اگر کالا دارای ایراد تولیدی، آسیب‌دیدگی پیش از تحویل یا مغایرت در مدل، رنگ یا سایز با سفارش ثبت‌شده باشد، هیچ‌یک از استثناهای انصراف مانع حقوق مشتری نیست و کالا با هزینه کامل فروشگاه مرجوع یا تعویض/بازپرداخت می‌شود.',
    'بازپرداخت وجه: پس از اعلام انصراف و دریافت/بررسی کالا یا تأیید لغو سفارش، بازپرداخت کامل وجه پرداختی در کوتاه‌ترین زمان و حداکثر ظرف ۷ روز کاری به همان حساب بانکی پرداخت‌کننده انجام می‌گیرد.',
    'شفافیت درباره تعویض سایز: تعویض سایز در حال حاضر به‌صورت مستقیم در سامانه انجام نمی‌شود؛ پیش از ثبت سفارش از جدول سایزبندی و ابزار «پیشنهاد هوشمند سایز» استفاده کنید. این محدودیت فنی به هیچ عنوان حق انصراف قانونی (ماده ۳۷) یا حق مرجوعی کالای معیوب/مغایر را محدود یا سلب نمی‌کند.',
    ...splitParagraphs(s.return_policy).filter(
      (line) =>
        !/تعویض سایز در حال حاضر/i.test(line) &&
        !/حق انصراف قانونی/i.test(line) &&
        !/ماده ۳۷/i.test(line)
    ),
  ];

  const complaintItems = [
    'در صورت بروز هرگونه سوال، تاخیر در ارسال، مغایرت سفارش یا شکایت، مشتری می‌تواند از طریق تلفن فروشگاه، اینستاگرام رسمی یا پیام در کانال تلگرام اقدام کند.',
    'لطفاً هنگام ثبت شکایت، شماره سفارش و شماره تماس ثبت‌شده در سفارش را اعلام نمایید تا بررسی سریع‌تر انجام شود.',
    'تمام پیام‌ها و شکایات در ساعات کاری فروشگاه (شنبه تا پنجشنبه ۱۰ تا ۱۴ و ۱۷ تا ۲۱:۳۰) بررسی و پاسخ اولیه حداکثر ظرف ۲۴ ساعت کاری ارائه می‌شود.',
    'در صورت عدم رضایت از نتیجه رسیدگی، پیگیری از طریق مراجع قانونی و سامانه‌های رسمی حمایت از مصرف‌کنندگان و تجارت الکترونیکی برای مشتری محفوظ است. پس از صدور گواهی رسمی نماد اعتماد الکترونیکی (اینماد)، امکان ثبت شکایت از طریق سامانه رسمی enamad.ir نیز در دسترس خواهد بود.',
  ];

  const sections = [
    { id: 'terms', icon: FileText, title: 'قوانین خرید و ثبت سفارش', items: termsItems },
    { id: 'payment', icon: CreditCard, title: 'قوانین پرداخت', items: paymentItems },
    { id: 'shipping', icon: Package, title: 'ارسال سفارش (پست و تیپاکس)', items: shippingItems },
    { id: 'returns', icon: RefreshCw, title: 'لغو سفارش، حق انصراف و مرجوعی', items: returnItems },
    { id: 'complaints', icon: MessageSquareWarning, title: 'ثبت و رسیدگی به شکایات', items: complaintItems },
  ];

  return (
    <div className="max-w-[1400px] mx-auto px-5 sm:px-6 pt-28 pb-16">
      <div className="font-fa-display text-xs text-nova tracking-wide mb-4">قوانین و حقوق مشتری</div>
      <h1 className="font-fa-display text-4xl sm:text-5xl mb-4">
        قوانین خرید، پرداخت، ارسال و مرجوعی
      </h1>
      <p className="text-ghost/80 leading-relaxed max-w-2xl mb-6">
        این صفحه شرایط خرید، نحوه پرداخت و ارسال، حقوق قانونی مشتری در لغو و مرجوعی و راه‌های پیگیری شکایات در فروشگاه {s.store_name} را به‌صورت شفاف مشخص می‌کند.
      </p>

      <nav className="flex flex-wrap gap-2 mb-10" aria-label="فهرست بخش‌های قوانین">
        {[
          { href: '#terms', label: 'قوانین خرید' },
          { href: '#payment', label: 'پرداخت' },
          { href: '#shipping', label: 'ارسال' },
          { href: '#returns', label: 'لغو و مرجوعی' },
          { href: '#complaints', label: 'رسیدگی به شکایات' },
          { href: '#support', label: 'اطلاعات فروشگاه' },
        ].map((item) => (
          <a
            key={item.href}
            href={item.href}
            className="h-9 px-3 border border-border bg-card/40 text-xs font-bold text-ghost hover:border-nova hover:text-nova inline-flex items-center transition-colors"
          >
            {item.label}
          </a>
        ))}
      </nav>

      {error && (
        <div className="mb-8 border border-sport/60 bg-card/60 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-ghost">
            <AlertTriangle size={16} className="text-sport shrink-0" />
            <span>بارگذاری آخرین تنظیمات قوانین از سرور ناموفق بود؛ متن پیش‌فرض رسمی نمایش داده می‌شود.</span>
          </div>
          <button
            onClick={reload}
            className="h-9 px-3 border border-nova text-nova text-xs font-bold inline-flex items-center gap-1.5"
          >
            <RefreshCw size={13} /> تلاش مجدد
          </button>
        </div>
      )}

      <div className="grid md:grid-cols-2 gap-6">
        {sections.map((sec) => (
          <section key={sec.id} id={sec.id} className="border border-border bg-card/40 p-6 scroll-mt-24">
            <div className="flex items-center gap-3 mb-4">
              <sec.icon size={20} className="text-nova shrink-0" />
              <h2 className="font-fa-display text-lg">{sec.title}</h2>
            </div>
            <ul className="space-y-3">
              {sec.items.map((t, idx) => (
                <li key={idx} className="flex gap-2.5 text-sm text-muted-foreground leading-relaxed">
                  <span className="w-1.5 h-1.5 bg-nova rounded-full shrink-0 mt-2" />
                  <span>{t}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}

        <section id="support" className="border border-border bg-card/40 p-6 scroll-mt-24">
          <div className="flex items-center gap-3 mb-4">
            <ShieldCheck size={20} className="text-nova shrink-0" />
            <h2 className="font-fa-display text-lg">اطلاعات رسمی فروشگاه و پشتیبانی</h2>
          </div>
          <div className="space-y-2.5 text-sm text-muted-foreground leading-relaxed">
            <p><strong className="text-ghost">نام فروشگاه:</strong> {s.store_name}</p>
            <p><strong className="text-ghost">نشانی:</strong> {s.address}</p>
            {s.postal_code && (
              <p>
                <strong className="text-ghost">کد پستی:</strong>{' '}
                <span className="font-mono-tech text-ghost" dir="ltr">{s.postal_code}</span>
              </p>
            )}
            <p className="flex items-center gap-2">
              <Clock size={14} className="text-nova shrink-0" />
              <span>{s.hours}</span>
            </p>
            <p className="text-xs text-sport">{s.closed_day}</p>
            <p className="text-xs">{s.online_note}</p>
            <p>
              <strong className="text-ghost">تلفن همراه:</strong>{' '}
              <a href={`tel:${s.phone}`} className="font-mono-tech text-nova hover:underline" dir="ltr">
                {s.phone}
              </a>
            </p>
            {s.landline_phone && (
              <p>
                <strong className="text-ghost">تلفن ثابت:</strong>{' '}
                <a href={`tel:${s.landline_phone}`} className="font-mono-tech text-nova hover:underline" dir="ltr">
                  {s.landline_phone}
                </a>
              </p>
            )}
            {s.support_email && (
              <p>
                <strong className="text-ghost">ایمیل پشتیبانی:</strong>{' '}
                <a href={`mailto:${s.support_email}`} className="font-mono-tech text-nova hover:underline" dir="ltr">
                  {s.support_email}
                </a>
              </p>
            )}
            {s.instagram_url && (
              <p>
                <strong className="text-ghost">اینستاگرام:</strong>{' '}
                <a href={s.instagram_url} target="_blank" rel="noreferrer" className="font-mono-tech text-nova hover:underline" dir="ltr">
                  @{s.instagram_id}
                </a>
              </p>
            )}
            {telegramChannelUrl && (
              <p>
                <strong className="text-ghost">کانال تلگرام:</strong>{' '}
                <a href={telegramChannelUrl} target="_blank" rel="noreferrer" className="text-nova hover:underline">
                  عضویت در کانال رسمی {s.store_name}
                </a>
              </p>
            )}
            <p className="text-xs pt-2 border-t border-border">{s.support_note}</p>
          </div>
        </section>
      </div>

      <div className="mt-10 border border-border bg-card/40 p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <p className="text-sm text-muted-foreground">
          سوالی درباره شرایط خرید، لغو سفارش یا حقوق قانونی خود دارید؟ مستقیم با ما در ارتباط باشید.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link to="/track" className="h-11 px-5 grid place-items-center border border-border hover:border-nova hover:text-nova transition-colors font-bold text-sm">
            پیگیری سفارش
          </Link>
          <Link to="/privacy" className="h-11 px-5 grid place-items-center border border-border hover:border-nova hover:text-nova transition-colors font-bold text-sm">
            حریم خصوصی
          </Link>
          <Link to="/contact" className="h-11 px-5 grid place-items-center bg-nova text-white font-bold hover:scale-[1.02] transition-transform text-sm">
            تماس با ما
          </Link>
        </div>
      </div>
    </div>
  );
}