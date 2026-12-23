import { useEffect, useState, useMemo, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { productsService } from '@/services/products';
import { categoriesService, matchProductCategory, mergeWithDefaultCategories } from '@/services/categories';
import ProductCard from '@/components/ProductCard';
import { SlidersHorizontal, Search, X, AlertTriangle, RefreshCw } from 'lucide-react';
import { totalStock, isSizeAvailable, isColorAvailable } from '@/lib/sizeEngine';
import { parseTomanInput } from '@/lib/currency';
import { useSeo } from '@/lib/useSeo';
import TomanInput from '@/components/ui/TomanInput';

const SORTS = [
  { value: '-created_date', label: 'جدیدترین' },
  { value: 'bestseller', label: 'پرفروش‌ترین' },
  { value: 'price', label: 'ارزان‌ترین' },
  { value: '-price', label: 'گران‌ترین' },
];

const fieldCls = 'shrink-0 h-10 bg-card border border-border px-3 text-xs text-ghost focus:border-nova outline-none';

export default function Products() {
  const [params, setParams] = useSearchParams();
  const category = params.get('category') || '';
  const [sort, setSort] = useState('-created_date');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [q, setQ] = useState('');
  const [sizeFilter, setSizeFilter] = useState('');
  const [colorFilter, setColorFilter] = useState('');
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [allProducts, setAllProducts] = useState([]);
  const [activeCategories, setActiveCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const mergedCategories = useMemo(
    () => mergeWithDefaultCategories(activeCategories, { includeOther: true }),
    [activeCategories]
  );

  const activeCategoryObj = useMemo(() => {
    if (!category) return null;
    const norm = category.trim().toLowerCase();
    return (
      mergedCategories.find(
        (c) =>
          String(c.slug || '').trim().toLowerCase() === norm ||
          String(c.id || '').trim().toLowerCase() === norm
      ) || null
    );
  }, [mergedCategories, category]);

  useSeo({
    title: activeCategoryObj ? `دسته‌بندی ${activeCategoryObj.name}` : 'کاتالوگ محصولات',
    description:
      activeCategoryObj?.description ||
      'همه محصولات نوا اسپرت با فیلتر دسته‌بندی، سایز، رنگ و قیمت.',
  });

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [prodRes, catRes] = await Promise.allSettled([
        productsService.getActiveProducts({ limit: 200 }),
        categoriesService.getActiveCategories(),
      ]);

      if (prodRes.status === 'fulfilled') {
        setAllProducts(prodRes.value || []);
      } else {
        setAllProducts([]);
        setError('در حال حاضر امکان بارگذاری کاتالوگ از سرور وجود ندارد. لطفاً دوباره تلاش کنید.');
      }

      if (catRes.status === 'fulfilled') {
        setActiveCategories(catRes.value || []);
      } else {
        setActiveCategories([]);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  const cats = useMemo(
    () => [
      { id: 'all', slug: '', name: 'همه', icon: '', count: allProducts.length },
      ...mergedCategories.map((c) => ({
        id: c.id,
        slug: c.slug,
        name: c.isOther ? `${c.name} (...)` : c.name,
        icon: c.icon,
        count: allProducts.filter((p) => matchProductCategory(p, c, mergedCategories)).length,
      })),
    ],
    [mergedCategories, allProducts]
  );

  const categoryScoped = useMemo(() => {
    if (!category) return allProducts;
    return allProducts.filter((p) => matchProductCategory(p, category, mergedCategories));
  }, [allProducts, category, mergedCategories]);

  const sizeOptions = useMemo(
    () => [...new Set(categoryScoped.flatMap((p) => p.sizes || []))],
    [categoryScoped]
  );
  const colorOptions = useMemo(
    () => [...new Set(categoryScoped.flatMap((p) => p.colors || []))],
    [categoryScoped]
  );

  // Reset stale size/color filters when switching to a category that doesn't contain them
  useEffect(() => {
    if (sizeFilter && !sizeOptions.includes(sizeFilter)) setSizeFilter('');
  }, [sizeFilter, sizeOptions]);

  useEffect(() => {
    if (colorFilter && !colorOptions.includes(colorFilter)) setColorFilter('');
  }, [colorFilter, colorOptions]);

  const visible = useMemo(() => {
    const term = q.trim().toLowerCase();
    const minParsed = parseTomanInput(minPrice, { allowEmpty: true, allowZero: true });
    const maxParsed = parseTomanInput(maxPrice, { allowEmpty: true, allowZero: true });
    const min = minParsed.ok ? minParsed.value : null;
    const max = maxParsed.ok ? maxParsed.value : null;

    const filtered = categoryScoped.filter((p) => {
      if (onlyAvailable && totalStock(p) <= 0) return false;
      if (term) {
        const hay = `${p.name || ''} ${p.code || ''} ${p.shortDescription || ''} ${p.fabric || ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      if (sizeFilter) {
        if (!(p.sizes || []).includes(sizeFilter)) return false;
        if (onlyAvailable && !isSizeAvailable(p, sizeFilter, colorFilter || null)) return false;
      }
      if (colorFilter) {
        if (!(p.colors || []).includes(colorFilter)) return false;
        if (onlyAvailable && !isColorAvailable(p, colorFilter, sizeFilter || null)) return false;
      }
      const effective = p.salePrice && p.salePrice < p.price ? p.salePrice : (p.price ?? 0);
      if (min != null && effective < min) return false;
      if (max != null && effective > max) return false;
      return true;
    });

    const priceOf = (p) => (p.salePrice && p.salePrice < p.price ? p.salePrice : (p.price ?? 0));
    if (sort === 'price') return [...filtered].sort((a, b) => priceOf(a) - priceOf(b));
    if (sort === '-price') return [...filtered].sort((a, b) => priceOf(b) - priceOf(a));
    if (sort === 'bestseller') {
      return [...filtered].sort((a, b) => Number(b.isBestseller) - Number(a.isBestseller));
    }
    return filtered;
  }, [categoryScoped, onlyAvailable, q, sizeFilter, colorFilter, minPrice, maxPrice, sort]);

  const setCategory = (slug) => {
    const next = new URLSearchParams(params);
    if (slug) next.set('category', slug); else next.delete('category');
    setParams(next);
  };

  const hasExtraFilter = Boolean(q || sizeFilter || colorFilter || minPrice || maxPrice || onlyAvailable || category);
  const clearExtra = () => {
    setQ('');
    setSizeFilter('');
    setColorFilter('');
    setMinPrice('');
    setMaxPrice('');
    setOnlyAvailable(false);
    if (category) setCategory('');
  };

  return (
    <div className="pt-20">
      {/* header */}
      <div className="max-w-[1400px] mx-auto px-5 sm:px-6 py-10">
        <div className="font-fa-display text-xs text-nova tracking-wide mb-2">
          {activeCategoryObj ? `دسته‌بندی · ${activeCategoryObj.name}` : 'کاتالوگ تخصصی پوشاک ورزشی'}
        </div>
        <h1 className="font-display text-5xl sm:text-7xl">
          {activeCategoryObj ? (
            <span className="text-nova">{activeCategoryObj.name}</span>
          ) : (
            <>
              <span className="text-nova">کاتالوگ</span> <span className="text-sport">محصولات</span>
            </>
          )}
        </h1>
        {activeCategoryObj?.description && (
          <p className="mt-3 max-w-xl text-sm text-muted-foreground leading-relaxed">
            {activeCategoryObj.description}
          </p>
        )}
      </div>

      {/* filters */}
      <div className="sticky top-16 z-40 bg-background/90 backdrop-blur border-y border-border">
        <div className="max-w-[1400px] mx-auto px-5 sm:px-6 py-3 space-y-2">
          <div className="flex items-center gap-3 overflow-x-auto scrollbar-hide">
            <SlidersHorizontal size={16} className="text-muted-foreground shrink-0" />
            {cats.map((c, idx) => {
              const isSelected =
                (!category && !c.slug) ||
                (Boolean(category) &&
                  (category.toLowerCase() === String(c.slug || '').toLowerCase() ||
                    category.toLowerCase() === String(c.id || '').toLowerCase()));
              const isAll = c.id === 'all';
              const isOther = c.slug === 'other';
              const isSport = !isAll && !isOther && idx % 2 === 0;
              const activeCls = isOther
                ? 'border-nova text-ghost bg-gradient-to-l from-nova/20 to-sport/20'
                : isSport
                  ? 'border-sport text-sport bg-sport/10'
                  : 'border-nova text-nova bg-nova/10';
              const idleCls = isOther
                ? 'border-border text-muted-foreground hover:border-sport/70 hover:text-ghost'
                : isSport
                  ? 'border-border text-muted-foreground hover:border-sport/70 hover:text-sport'
                  : 'border-border text-muted-foreground hover:border-nova/70 hover:text-nova';
              return (
                <button
                  key={c.id || c.slug || 'all'}
                  onClick={() => setCategory(c.slug)}
                  className={`shrink-0 h-9 px-4 text-xs font-bold border transition-all inline-flex items-center gap-1.5 ${
                    isSelected ? activeCls : idleCls
                  }`}
                >
                  {c.icon && <span>{c.icon}</span>}
                  {!isAll && (
                    <span
                      aria-hidden="true"
                      className={`w-1.5 h-1.5 shrink-0 ${
                        isOther
                          ? 'bg-gradient-to-br from-nova to-sport'
                          : isSport
                            ? 'bg-sport'
                            : 'bg-nova'
                      }`}
                    />
                  )}
                  <span>{c.name}</span>
                  <span className="text-[10px] opacity-75 tabular-nums">
                    ({c.count.toLocaleString('fa-IR')})
                  </span>
                </button>
              );
            })}
            <div className="shrink-0 w-px h-6 bg-border mx-1" />
            <select value={sort} onChange={(e) => setSort(e.target.value)} className={fieldCls}>
              {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
            <button
              onClick={() => setOnlyAvailable((v) => !v)}
              className={`shrink-0 h-9 px-4 text-xs font-bold border transition-all ${
                onlyAvailable ? 'border-sport text-sport bg-sport/10' : 'border-border text-muted-foreground'
              }`}
            >
              فقط موجود
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 basis-full sm:basis-auto min-w-[160px]">
              <Search size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="جست‌وجوی نام یا کد محصول"
                className="w-full h-10 bg-card border border-border pr-9 pl-3 text-xs text-ghost focus:border-nova outline-none"
              />
            </div>
            {sizeOptions.length > 0 && (
              <select value={sizeFilter} onChange={(e) => setSizeFilter(e.target.value)} className={`${fieldCls} flex-1 sm:flex-none min-w-[110px]`}>
                <option value="">همه سایزها</option>
                {sizeOptions.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            )}
            {colorOptions.length > 0 && (
              <select value={colorFilter} onChange={(e) => setColorFilter(e.target.value)} className={`${fieldCls} flex-1 sm:flex-none min-w-[110px]`}>
                <option value="">همه رنگ‌ها</option>
                {colorOptions.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            )}
            <TomanInput
              value={minPrice}
              onChange={setMinPrice}
              placeholder="از قیمت (تومان)"
              aria-label="حداقل قیمت به تومان"
              className="flex-1 sm:flex-none min-w-[120px] sm:w-32"
              inputClassName="w-full h-10 bg-card border border-border px-2.5 text-xs font-mono-tech text-ghost focus:border-nova outline-none"
            />
            <TomanInput
              value={maxPrice}
              onChange={setMaxPrice}
              placeholder="تا قیمت (تومان)"
              aria-label="حداکثر قیمت به تومان"
              className="flex-1 sm:flex-none min-w-[120px] sm:w-32"
              inputClassName="w-full h-10 bg-card border border-border px-2.5 text-xs font-mono-tech text-ghost focus:border-nova outline-none"
            />
            {hasExtraFilter && (
              <button
                onClick={clearExtra}
                className="shrink-0 h-10 px-3 text-xs text-muted-foreground hover:text-sport flex items-center gap-1 border border-border"
              >
                <X size={12} /> پاک کردن
              </button>
            )}
          </div>
        </div>
      </div>

      {/* grid */}
      <div className="max-w-[1400px] mx-auto px-5 sm:px-6 py-8">
        {loading ? (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {Array.from({ length: 8 }).map((_, i) => <div key={i} className="aspect-[3/4] bg-card animate-pulse" />)}
          </div>
        ) : error ? (
          <div className="text-center py-20 border border-sport/50 bg-card/40 px-5">
            <AlertTriangle size={28} className="text-sport mx-auto mb-3" />
            <p className="text-sm text-ghost mb-4">{error}</p>
            <button
              onClick={loadCatalog}
              className="h-11 px-5 border border-nova text-nova text-xs font-bold inline-flex items-center gap-2 hover:bg-nova/10"
            >
              <RefreshCw size={14} /> تلاش مجدد
            </button>
          </div>
        ) : visible.length === 0 ? (
          <div className="text-center py-24 border border-border bg-card/30 px-5">
            <p className="font-fa-display text-sm text-ghost">محصولی یافت نشد</p>
            <p className="text-xs text-muted-foreground mt-2 tabular-nums">
              {activeCategoryObj
                ? `هنوز محصولی در دسته‌بندی «${activeCategoryObj.name}» ثبت نشده است (۰ محصول).`
                : allProducts.length === 0
                  ? 'هنوز محصول فعالی در فروشگاه ثبت نشده است.'
                  : 'محصولی با فیلترهای انتخابی شما یافت نشد.'}
            </p>
            {hasExtraFilter && (
              <button onClick={clearExtra} className="mt-4 text-xs font-bold text-nova hover:underline">پاک کردن فیلترها</button>
            )}
          </div>
        ) : (
          <>
            <div className="font-mono-tech text-xs text-muted-foreground mb-4">{visible.length} محصول</div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {visible.map((p, i) => <ProductCard key={p.id} product={p} index={i} />)}
            </div>
          </>
        )}
      </div>
    </div>
  );
}