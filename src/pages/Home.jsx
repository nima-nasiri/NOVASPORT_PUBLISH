import { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { productsService } from '@/services/products';
import { categoriesService, matchProductCategory, mergeWithDefaultCategories } from '@/services/categories';
import { Image } from '@/components/ui/image';
import { ArrowLeft, Zap, TrendingUp, Shirt, MapPin, Clock, Truck, AlertTriangle, RefreshCw } from 'lucide-react';
import ProductCard from '@/components/ProductCard';
import CategoryVisual from '@/components/CategoryVisual';
import TelegramIcon from '@/components/ui/TelegramIcon';
import { BRAND } from '@/lib/brand';
import { useSeo } from '@/lib/useSeo';
import { useStoreSettings } from '@/lib/useStoreSettings';

export default function Home() {
  const [allProducts, setAllProducts] = useState([]);
  const [newProducts, setNewProducts] = useState([]);
  const [bestsellers, setBestsellers] = useState([]);
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const s = useStoreSettings();

  useSeo({
    title: 'پوشاک ورزشی حرفه‌ای',
    description: 'کالکشن پوشاک ورزشی نوا اسپرت با انتخاب سایز هوشمند، موجودی دقیق سایز و رنگ و ثبت سفارش سریع.',
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [prodRes, catRes] = await Promise.allSettled([
        productsService.getActiveProducts({ sort: '-created_date', limit: 60 }),
        categoriesService.getActiveCategories(),
      ]);

      if (prodRes.status === 'fulfilled') {
        const prods = prodRes.value || [];
        setAllProducts(prods);
        setNewProducts(prods.filter((p) => p.isNew).slice(0, 4));
        setBestsellers(prods.filter((p) => p.isBestseller).slice(0, 4));
      } else {
        setAllProducts([]);
        setNewProducts([]);
        setBestsellers([]);
      }

      if (catRes.status === 'fulfilled') {
        setCategories(catRes.value || []);
      } else {
        setCategories([]);
      }

      if (prodRes.status === 'rejected' && catRes.status === 'rejected') {
        setError('در حال حاضر امکان دریافت اطلاعات فروشگاه از سرور وجود ندارد. لطفاً دوباره تلاش کنید.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  return (
    <div>
      {/* HERO */}
      <section className="relative min-h-[100svh] flex items-center overflow-hidden">
        <div className="absolute inset-0">
          {s.hero_image ? (
            <Image src={s.hero_image} alt={`${s.store_name} hero`} className="w-full h-full object-cover opacity-50" />
          ) : (
            <div className="w-full h-full bg-[radial-gradient(circle_at_25%_25%,rgba(37,99,235,0.22),transparent_48%),radial-gradient(circle_at_80%_70%,rgba(239,68,68,0.18),transparent_45%),linear-gradient(135deg,#090b10_0%,#111520_100%)]" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-background via-background/40 to-background/20" />
        </div>

        <div className="relative max-w-[1400px] mx-auto px-5 sm:px-6 w-full pt-20">
          <div className="text-xs font-bold text-nova tracking-wide mb-5 animate-slide-up">
            کالکشن تخصصی پوشاک ورزشی — NOVA SPORT
          </div>

          <h1 className="font-display leading-[0.85] kinetic-text animate-slide-up" style={{ animationDelay: '0.1s' }}>
            <span className="block text-nova text-[18vw] sm:text-[14vw] md:text-[11rem]">NOVA</span>
            <span className="block text-sport text-[18vw] sm:text-[14vw] md:text-[11rem] -mt-2">SPORT</span>
          </h1>

          <p className="mt-6 max-w-md text-sm sm:text-base text-muted-foreground leading-relaxed animate-slide-up" style={{ animationDelay: '0.3s' }}>
            پوشاک ورزشی حرفه‌ای برای ورزشکارانی که مرز سرعت و قدرت را جابه‌جا می‌کنند. انتخاب دقیق سایز، بررسی موجودی و ثبت سفارش سریع.
          </p>

          <div className="mt-8 flex flex-wrap gap-3 animate-slide-up" style={{ animationDelay: '0.5s' }}>
            <Link to="/products"
              className="h-14 px-8 grid place-items-center bg-nova text-white font-bold tracking-wide clip-speed hover:scale-105 transition-transform whitespace-nowrap">
              مشاهده محصولات
            </Link>
            <Link to="/track"
              className="h-14 px-8 grid place-items-center border border-border text-ghost font-bold tracking-wide hover:border-nova transition-colors whitespace-nowrap">
              پیگیری سفارش
            </Link>
          </div>
        </div>

        <div className="absolute bottom-6 left-1/2 -translate-x-1/2 text-[11px] text-muted-foreground animate-pulse">
          اسکرول به پایین ↓
        </div>
      </section>

      {/* MARQUEE */}
      <div className="border-y border-border overflow-hidden bg-card/30 py-3">
        <div className="flex animate-marquee whitespace-nowrap">
          {Array.from({ length: 8 }).map((_, i) => (
            <span key={i} className="font-fa-display text-base mx-6">
              <span className="text-nova">سرعت</span> · <span className="text-sport">قدرت</span> · <span className="text-ghost">دقت در سایزبندی</span> ·
            </span>
          ))}
        </div>
      </div>

      {/* ERROR BANNER */}
      {error && (
        <div className="max-w-[1400px] mx-auto px-5 sm:px-6 pt-10">
          <div className="border border-sport/60 bg-card/60 p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3 text-sm text-ghost">
              <AlertTriangle size={18} className="text-sport shrink-0" />
              <span>{error}</span>
            </div>
            <button
              onClick={loadData}
              className="h-10 px-4 border border-nova text-nova text-xs font-bold flex items-center gap-2 hover:bg-nova/10 transition-colors"
            >
              <RefreshCw size={14} /> تلاش مجدد
            </button>
          </div>
        </div>
      )}

      {/* NEW ARRIVALS */}
      <Section
        title="تازه‌ترین‌های فروشگاه"
        subtitle="جدیدترین محصولات"
        icon={<Zap size={16} className="text-nova" />}
        products={newProducts}
        loading={loading}
        error={error}
        emptyText="هنوز محصول جدیدی منتشر نشده است."
      />

      {/* BESTSELLERS */}
      <Section
        title="محبوب‌ترین انتخاب ورزشکاران"
        subtitle="پرفروش‌ترین‌ها"
        icon={<TrendingUp size={16} className="text-sport" />}
        products={bestsellers}
        loading={loading}
        error={error}
        emptyText="هنوز محصول پرفروشی ثبت نشده است."
      />

      {/* CATEGORIES (Default 7 + سایر (...) merged with Firestore) */}
      <section className="max-w-[1400px] mx-auto px-5 sm:px-6 py-16">
        <div className="flex items-center justify-between gap-2 mb-8">
          <div className="flex items-center gap-2.5">
            <span className="flex flex-col gap-0.5" aria-hidden="true">
              <span className="w-1 h-2.5 bg-nova block" />
              <span className="w-1 h-2.5 bg-sport block" />
            </span>
            <Shirt size={16} className="text-nova" />
            <h2 className="font-fa-display text-xl sm:text-2xl">
              دسته‌بندی <span className="text-sport">محصولات</span>
            </h2>
          </div>
          <Link to="/products" className="text-xs font-bold text-nova hover:text-sport transition-colors whitespace-nowrap">
            مشاهده همه →
          </Link>
        </div>
        {loading ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="h-44 bg-card animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {(() => {
              const displayCategories = mergeWithDefaultCategories(categories, { includeOther: true });
              return displayCategories.map((c, i) => {
                const count = allProducts.filter((p) => matchProductCategory(p, c, displayCategories)).length;
                const isOther = Boolean(c.isOther);
                const isSport = !isOther && i % 2 === 1;
                const hoverBorder = isOther
                  ? 'hover:border-nova/80'
                  : isSport
                    ? 'hover:border-sport/80'
                    : 'hover:border-nova/80';
                const frameHoverBorder = isOther
                  ? 'group-hover:border-sport/70'
                  : isSport
                    ? 'group-hover:border-sport'
                    : 'group-hover:border-nova';
                const titleHover = isOther
                  ? 'group-hover:text-nova'
                  : isSport
                    ? 'group-hover:text-sport'
                    : 'group-hover:text-nova';
                const topBarClass = isOther
                  ? 'bg-gradient-to-l from-nova via-white/30 to-sport'
                  : isSport
                    ? 'bg-sport/60 group-hover:bg-sport'
                    : 'bg-nova/60 group-hover:bg-nova';
                const glowClass = isOther
                  ? 'bg-[radial-gradient(circle_at_50%_0%,rgba(0,87,255,0.16),transparent_55%),radial-gradient(circle_at_50%_100%,rgba(255,0,60,0.14),transparent_55%)]'
                  : isSport
                    ? 'bg-[radial-gradient(circle_at_50%_0%,rgba(255,0,60,0.16),transparent_62%)]'
                    : 'bg-[radial-gradient(circle_at_50%_0%,rgba(0,87,255,0.18),transparent_62%)]';
                const badgeClass =
                  count > 0
                    ? isSport
                      ? 'border-sport/50 text-sport bg-sport/10'
                      : 'border-nova/50 text-nova bg-nova/10'
                    : isOther
                      ? 'border-border/80 text-muted-foreground group-hover:border-nova/40'
                      : isSport
                        ? 'border-sport/25 text-muted-foreground group-hover:border-sport/50 group-hover:text-sport/90'
                        : 'border-nova/25 text-muted-foreground group-hover:border-nova/50 group-hover:text-nova/90';

                return (
                  <Link
                    key={c.id || c.slug}
                    to={`/products?category=${encodeURIComponent(c.slug)}`}
                    className={`group relative overflow-hidden border border-border bg-card/35 p-4 sm:p-5 ${hoverBorder} transition-all duration-300 text-center pulse-hover flex flex-col items-center justify-center gap-2`}
                    style={{ animation: `slideUp 0.5s ${i * 0.05}s both` }}
                  >
                    <span
                      aria-hidden="true"
                      className={`absolute inset-x-0 top-0 h-[2px] transition-colors duration-300 ${topBarClass}`}
                    />
                    <span
                      aria-hidden="true"
                      className={`absolute inset-0 pointer-events-none opacity-60 group-hover:opacity-100 transition-opacity duration-300 ${glowClass}`}
                    />
                    <CategoryVisual
                      category={c}
                      width={200}
                      className={`relative z-10 w-24 h-24 border border-border mb-1 ${frameHoverBorder} transition-colors`}
                      imgClassName="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                    <div className={`relative z-10 text-sm font-bold ${titleHover} transition-colors`}>
                      {isOther ? `${c.name} (...)` : c.name}
                    </div>
                    {c.description && (
                      <div className="relative z-10 text-[11px] text-muted-foreground line-clamp-1">{c.description}</div>
                    )}
                    <div
                      className={`relative z-10 text-[10px] font-bold px-2.5 py-0.5 mt-0.5 border tabular-nums transition-colors inline-flex items-center gap-1.5 ${badgeClass}`}
                    >
                      <span
                        aria-hidden="true"
                        className={`w-1.5 h-1.5 shrink-0 ${
                          isOther
                            ? 'bg-gradient-to-br from-nova to-sport'
                            : isSport
                              ? 'bg-sport'
                              : 'bg-nova'
                        } ${count === 0 ? 'opacity-65' : ''}`}
                      />
                      <span>{count.toLocaleString('fa-IR')} محصول</span>
                    </div>
                  </Link>
                );
              });
            })()}
          </div>
        )}
      </section>

      {/* STORE INFO */}
      <section className="max-w-[1400px] mx-auto px-5 sm:px-6 pb-8">
        <div className="grid sm:grid-cols-3 gap-3">
          <div className="border border-border bg-card/40 p-5">
            <div className="flex items-center gap-2 mb-2">
              <MapPin size={15} className="text-nova" />
              <span className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">آدرس فروشگاه</span>
            </div>
            <p className="text-sm leading-relaxed">{s.address}</p>
          </div>
          <div className="border border-border bg-card/40 p-5">
            <div className="flex items-center gap-2 mb-2">
              <Clock size={15} className="text-nova" />
              <span className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">ساعات کاری</span>
            </div>
            <p className="text-sm leading-relaxed">{s.hours}</p>
            <p className="text-xs text-muted-foreground mt-2">{s.closed_day}</p>
            <p className="text-xs text-muted-foreground mt-2 leading-relaxed">{s.online_note}</p>
          </div>
          <div className="border border-border bg-card/40 p-5">
            <div className="flex items-center gap-2 mb-2">
              <Truck size={15} className="text-nova" />
              <span className="font-mono-tech text-[10px] text-muted-foreground tracking-widest">ارسال</span>
            </div>
            <p className="text-sm leading-relaxed">{s.shipping_note}</p>
          </div>
        </div>
      </section>

      {/* CTA STRIP */}
      <section className="max-w-[1400px] mx-auto px-5 sm:px-6 pb-8">
        <div className="border border-border bg-card/40 p-6 sm:p-12 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div>
            <h3 className="font-fa-display text-2xl sm:text-3xl mb-2">آماده‌ای سریع‌تر بشی؟</h3>
            <p className="text-sm text-muted-foreground">{s.online_note}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <a
              href={s.telegram_channel || BRAND.telegramChannel}
              target="_blank"
              rel="noreferrer"
              className="h-14 px-6 grid place-items-center border border-nova text-nova font-bold hover:bg-nova/10 transition-colors whitespace-nowrap"
            >
              <span className="flex items-center gap-2">
                <TelegramIcon size={18} /> دنبال کردن NOVA SPORT در تلگرام
              </span>
            </a>
            <Link to="/products"
              className="h-14 px-8 grid place-items-center bg-sport text-white font-bold clip-speed hover:scale-105 transition-transform whitespace-nowrap">
              <span className="flex items-center gap-2">شروع خرید <ArrowLeft size={18} /></span>
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

function Section({ title, subtitle, icon, products, loading, error, emptyText }) {
  return (
    <section className="max-w-[1400px] mx-auto px-5 sm:px-6 py-12">
      <div className="flex items-end justify-between mb-6">
        <div>
          <div className="flex items-center gap-2 mb-1">{icon}<span className="font-mono-tech text-xs text-muted-foreground tracking-widest">{title}</span></div>
          <h2 className="font-fa-display text-2xl sm:text-3xl">{subtitle}</h2>
        </div>
        <Link to="/products" className="text-xs font-mono-tech text-nova hover:underline">همه →</Link>
      </div>

      {loading ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="aspect-[3/4] bg-card animate-pulse" />
          ))}
        </div>
      ) : products.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {error ? 'امکان بارگذاری این بخش وجود ندارد.' : emptyText}
        </p>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {products.map((p, i) => <ProductCard key={p.id} product={p} index={i} />)}
        </div>
      )}
    </section>
  );
}