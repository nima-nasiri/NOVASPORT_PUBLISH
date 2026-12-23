import { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import { productsService } from '@/services/products';
import { categoriesService, findCategoryForProduct } from '@/services/categories';
import { Image } from '@/components/ui/image';
import { ArrowRight, ShoppingBag, ShoppingCart, Layers, Ruler, Check, Sparkles, AlertTriangle, RefreshCw } from 'lucide-react';
import { useCart } from '@/lib/CartContext';
import SizeFinder from '@/components/SizeFinder';
import SizeChartTable from '@/components/SizeChartTable';
import OrderDrawer from '@/components/OrderDrawer';
import ProductCard from '@/components/ProductCard';
import WishlistButton from '@/components/WishlistButton';
import { formatPrice, formatMeasurements, hasNumericMeasurements } from '@/lib/brand';
import {
  hasVariants,
  hasValidSizeChart,
  parseSizeChart,
  defaultFieldsForCategory,
  recommend,
  getVariant,
  getVariantStock,
  isSizeAvailable,
  isColorAvailable,
  sizeStockMap,
  totalStock,
} from '@/lib/sizeEngine';
import { loadSavedMeasurements } from '@/lib/customerProfile';
import { useSeo } from '@/lib/useSeo';
import { useStoreSettings } from '@/lib/useStoreSettings';

export default function ProductDetail() {
  const { id } = useParams();
  const [product, setProduct] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeImg, setActiveImg] = useState(0);
  const [size, setSize] = useState(null);
  const [measurements, setMeasurements] = useState(null);
  const [color, setColor] = useState(null);
  const [fit, setFit] = useState(null);
  const [suggestedSize, setSuggestedSize] = useState(null);
  const [finderOpen, setFinderOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  const [selectionWarning, setSelectionWarning] = useState('');
  const [related, setRelated] = useState([]);
  const [matchedCategory, setMatchedCategory] = useState(null);
  const [addedFeedback, setAddedFeedback] = useState(false);
  const addedTimerRef = useRef(null);
  const galleryRef = useRef(null);
  const { addItem } = useCart();
  const settings = useStoreSettings();

  useEffect(() => {
    return () => {
      if (addedTimerRef.current) clearTimeout(addedTimerRef.current);
    };
  }, []);

  const seoSale = Number(product?.salePrice ?? product?.sale_price ?? 0);
  const seoReg = Number(product?.price || 0);
  const seoUnitPrice =
    Number.isFinite(seoSale) && seoSale > 0 && seoSale < seoReg ? seoSale : seoReg;
  const seoStock = product ? totalStock(product) : 0;
  const seoImages = Array.isArray(product?.images) ? product.images.filter(Boolean) : [];
  const seoInStock = Boolean(product && seoStock > 0 && seoUnitPrice > 0);
  const seoCategoryName = matchedCategory?.name || product?.categoryId || product?.category || '';
  const seoProductUrl =
    typeof window !== 'undefined' && product?.id
      ? `${window.location.origin}/product/${product.id}`
      : undefined;

  useSeo({
    title: product
      ? `${product.name}${product.code ? ` | ${product.code}` : ''}`
      : !loading && !product
        ? 'محصول یافت نشد'
        : 'محصول',
    description: product?.shortDescription || product?.description?.slice(0, 160),
    image: seoImages[0],
    type: product ? 'product' : 'website',
    path: product?.id ? `/product/${product.id}` : undefined,
    noindex: !loading && (!product || Boolean(error)),
    priceAmount: product && seoUnitPrice > 0 ? seoUnitPrice : undefined,
    priceCurrency: 'IRT',
    availability: product ? (seoInStock ? 'instock' : 'oos') : undefined,
    jsonLd: product
      ? {
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: product.name,
          sku: product.code || product.id,
          ...(seoImages.length ? { image: seoImages } : {}),
          description: product.shortDescription || product.description || product.name,
          brand: { '@type': 'Brand', name: 'NOVA SPORT' },
          ...(seoCategoryName ? { category: seoCategoryName } : {}),
          offers: {
            '@type': 'Offer',
            ...(seoProductUrl ? { url: seoProductUrl } : {}),
            priceCurrency: 'IRT',
            price: String(Math.max(0, Math.round(seoUnitPrice))),
            availability: seoInStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
            itemCondition: 'https://schema.org/NewCondition',
          },
        }
      : undefined,
  });

  const loadProduct = useCallback(async () => {
    setLoading(true);
    setError('');
    setActiveImg(0);
    setSize(null);
    setMeasurements(null);
    setFit(null);
    setSuggestedSize(null);
    setColor(null);
    setPendingAction(null);
    setSelectionWarning('');
    try {
      const p = await productsService.getProductById(id);
      setProduct(p);
      const soleColor = p?.colors?.length === 1 ? p.colors[0] : null;
      if (soleColor) {
        setColor(soleColor);
      }
      if (p) {
        const ONE_SIZE = new Set(['تک‌سایز', 'تک سایز', 'فری‌سایز', 'فری سایز', 'OS', 'ONE SIZE', 'ONESIZE']);
        const listSizes = Array.isArray(p.sizes)
          ? p.sizes.map((s) => String(s || '').trim()).filter((s) => s && !ONE_SIZE.has(s.toUpperCase()))
          : [];
        const variantSizes = Array.isArray(p.variants)
          ? [...new Set(p.variants.map((v) => String(v?.size || '').trim()).filter((s) => s && !ONE_SIZE.has(s.toUpperCase())))]
          : [];
        const prodSizes = listSizes.length > 0 ? listSizes : variantSizes;
        const needsMeas = prodSizes.length > 0 || hasValidSizeChart(p);
        const saved = needsMeas ? loadSavedMeasurements() : null;
        if (needsMeas && saved?.measurements) {
          const chart = parseSizeChart(p.sizeChart || p.size_chart);
          const neededFields = chart?.hasMeasurements
            ? (chart.activeFields?.length ? chart.activeFields : chart.fields || [])
            : defaultFieldsForCategory(p.categoryId || p.category || '', p.name || '');
          if (neededFields.length > 0 && neededFields.every((f) => saved.measurements[f] != null)) {
            const matched = {};
            for (const f of neededFields) matched[f] = saved.measurements[f];
            setMeasurements(matched);
            setFit(saved.fit || 'normal');
            if (chart?.hasMeasurements) {
              const rec = recommend(chart, matched, saved.fit || 'normal', p, soleColor);
              const firstAvail = (rec.options || []).find((o) => o.available !== false);
              if (firstAvail?.size) setSuggestedSize(firstAvail.size);
            }
          }
        }
      }
    } catch {
      setProduct(null);
      setError('در حال حاضر امکان بارگذاری اطلاعات این محصول وجود ندارد.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  const refreshLiveProduct = useCallback(async () => {
    try {
      const fresh = await productsService.getProductById(id);
      if (fresh) setProduct(fresh);
    } catch {
      // Ignore silent refresh failure; existing view remains usable
    }
  }, [id]);

  useEffect(() => {
    loadProduct();
  }, [loadProduct]);

  useEffect(() => {
    const onStockChanged = () => {
      refreshLiveProduct();
    };
    window.addEventListener('nova:stock-changed', onStockChanged);
    return () => window.removeEventListener('nova:stock-changed', onStockChanged);
  }, [refreshLiveProduct]);

  useEffect(() => {
    const slug = product?.categoryId || product?.category;
    if (!slug) {
      setMatchedCategory(null);
      return;
    }
    let alive = true;
    categoriesService
      .getActiveCategories()
      .then((cats) => {
        if (!alive) return;
        setMatchedCategory(findCategoryForProduct(product, cats || []));
      })
      .catch(() => {
        if (alive) setMatchedCategory(findCategoryForProduct(product, []));
      });
    return () => {
      alive = false;
    };
  }, [product]);

  useEffect(() => {
    if (!product?.id || !(product.categoryId || product.category)) {
      setRelated([]);
      return;
    }
    productsService
      .getRelatedProducts(product, 4)
      .then(setRelated)
      .catch(() => setRelated([]));
  }, [product]);

  if (loading) {
    return (
      <div className="pt-24 max-w-[1400px] mx-auto px-5">
        <div className="grid md:grid-cols-2 gap-8">
          <div className="aspect-[3/4] bg-card animate-pulse" />
          <div className="space-y-4">
            <div className="h-8 bg-card animate-pulse" />
            <div className="h-4 bg-card animate-pulse w-1/2" />
            <div className="h-20 bg-card animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="pt-32 max-w-lg mx-auto px-5 text-center">
        <AlertTriangle size={36} className="text-sport mx-auto mb-4" />
        <p className="text-sm text-ghost mb-4">{error}</p>
        <div className="flex items-center justify-center gap-4">
          <button
            onClick={loadProduct}
            className="h-11 px-5 border border-nova text-nova text-xs font-bold inline-flex items-center gap-2 hover:bg-nova/10"
          >
            <RefreshCw size={14} /> تلاش مجدد
          </button>
          <Link to="/products" className="text-sm text-muted-foreground hover:text-nova">→ بازگشت به کاتالوگ</Link>
        </div>
      </div>
    );
  }

  if (!product) {
    return (
      <div className="pt-32 max-w-[1400px] mx-auto px-5 text-center">
        <p className="font-mono-tech text-sm text-muted-foreground">PRODUCT UNAVAILABLE</p>
        <p className="text-sm text-muted-foreground mt-2">این محصول یافت نشد یا در حال حاضر غیرفعال است.</p>
        <Link to="/products" className="text-nova text-sm mt-4 inline-block">→ بازگشت به کاتالوگ</Link>
      </div>
    );
  }

  const ONE_SIZE_SET = new Set(['تک‌سایز', 'تک سایز', 'فری‌سایز', 'فری سایز', 'OS', 'ONE SIZE', 'ONESIZE']);
  const totalAvailable = totalStock(product);
  const soldOut = totalAvailable <= 0;
  const usesVariants = hasVariants(product);
  const needsColor = (product.colors?.length || 0) > 0;
  const explicitListSizes = Array.isArray(product.sizes)
    ? product.sizes.map((s) => String(s || '').trim()).filter((s) => s && !ONE_SIZE_SET.has(s.toUpperCase()))
    : [];
  const explicitVariantSizes = Array.isArray(product.variants)
    ? [...new Set(product.variants.map((v) => String(v?.size || '').trim()).filter((s) => s && !ONE_SIZE_SET.has(s.toUpperCase())))]
    : [];
  const displaySizes = explicitListSizes.length > 0 ? explicitListSizes : explicitVariantSizes;
  const hasSizes = displaySizes.length > 0;
  const effectiveSize = hasSizes ? size : 'تک‌سایز';
  const stockMap = sizeStockMap(product);
  const images = product.images?.length ? product.images : [];
  const salePrice = Number(product.salePrice ?? product.sale_price);
  const hasSale = Number.isFinite(salePrice) && salePrice > 0 && salePrice < Number(product.price || 0);
  const unitPrice = hasSale ? salePrice : product.price;

  const selectedVariant =
    usesVariants && effectiveSize && (!needsColor || color)
      ? getVariant(product, effectiveSize, needsColor ? color : '')
      : null;

  const selectedComboStock = effectiveSize
    ? getVariantStock(product, effectiveSize, needsColor ? color || '' : '')
    : null;

  const handleSelectColor = (c) => {
    setColor(c);
    setSelectionWarning('');
    if (hasSizes && size && usesVariants && !isSizeAvailable(product, size, c)) {
      setSize(null);
    }
  };

  const handleSelectSize = (s) => {
    setSize(s);
    setSelectionWarning('');
    if (color && usesVariants && !isColorAvailable(product, color, s)) {
      setColor(null);
    }
  };

  const requiresMeasurements = hasSizes || hasValidSizeChart(product);
  const measurementsReady = hasNumericMeasurements(measurements);

  const validateSelection = ({ allowOpenSizeFinderForAction = null } = {}) => {
    if (soldOut) {
      setSelectionWarning('این محصول در حال حاضر ناموجود است.');
      return false;
    }
    if (needsColor && !color) {
      setSelectionWarning('لطفاً رنگ مورد نظر را انتخاب کنید.');
      return false;
    }
    if (requiresMeasurements && !measurementsReady) {
      setSelectionWarning(
        'تکمیل بخش پیشنهاد سایز و وارد کردن اندازه‌های عددی (مانند طول پا، دور کمر و ...) قبل از ثبت سفارش الزامی است.'
      );
      if (allowOpenSizeFinderForAction) {
        setPendingAction(allowOpenSizeFinderForAction);
        setFinderOpen(true);
      }
      return false;
    }
    if (hasSizes && (!size || ONE_SIZE_SET.has(String(size).trim().toUpperCase()))) {
      setSelectionWarning('انتخاب سایز قبل از ثبت درخواست سفارش الزامی است؛ لطفاً یکی از سایزهای موجود را انتخاب کنید.');
      return false;
    }
    if (!isSizeAvailable(product, effectiveSize, needsColor ? color : null)) {
      setSelectionWarning('این ترکیب سایز و رنگ در حال حاضر ناموجود است.');
      return false;
    }
    setSelectionWarning('');
    return true;
  };

  const commitAddToCart = (override = {}) => {
    const finalSize = override.size || effectiveSize;
    const finalMeas = override.measurements || measurements || null;
    const finalSuggested = override.suggested ?? suggestedSize ?? null;
    const finalFit = override.fit ?? fit ?? null;
    const finalVariant =
      usesVariants && finalSize && (!needsColor || color)
        ? getVariant(product, finalSize, needsColor ? color : '')
        : selectedVariant;
    const finalStock = finalSize
      ? getVariantStock(product, finalSize, needsColor ? color || '' : '')
      : selectedComboStock;

    const sourceEl = override.sourceEl || galleryRef.current;
    const rawRect = sourceEl?.getBoundingClientRect?.();
    const originRect =
      rawRect && rawRect.width > 0 && rawRect.height > 0
        ? {
            left: rawRect.left,
            top: rawRect.top,
            width: rawRect.width,
            height: rawRect.height,
          }
        : null;

    const res = addItem({
      product_id: product.id,
      code: product.code,
      name: product.name,
      categoryId: product.categoryId || product.category || '',
      price: unitPrice,
      image: images[0] || '',
      size: finalSize,
      color: color || '',
      requiresColor: needsColor,
      variantId: finalVariant?.variantId || product.defaultVariantId || '',
      variantSku: finalVariant?.sku || product.code,
      maxStock: finalStock,
      measurements: finalMeas,
      suggestedSize: finalSuggested,
      fit: finalFit,
      originRect,
    });

    if (res?.ok) {
      if (res.clampedAtMax) {
        setSelectionWarning(`حداکثر موجودی این ترکیب (${res.maxStock} عدد) هم‌اکنون در سبد خرید شماست.`);
      } else {
        setSelectionWarning('');
      }
      setAddedFeedback(true);
      if (addedTimerRef.current) clearTimeout(addedTimerRef.current);
      addedTimerRef.current = setTimeout(() => {
        setAddedFeedback(false);
        addedTimerRef.current = null;
      }, 1600);
    } else if (res?.message) {
      setSelectionWarning(res.message);
    }
  };

  const handleAddToCart = (e) => {
    const sourceEl = e?.currentTarget || null;
    if (!validateSelection({ allowOpenSizeFinderForAction: 'addToCart' })) return;
    commitAddToCart({ sourceEl });
  };

  const handleQuickOrder = () => {
    if (!validateSelection({ allowOpenSizeFinderForAction: 'quickOrder' })) return;
    setDrawerOpen(true);
  };

  return (
    <div className="pt-20 pb-20 md:pb-0">
      {/* breadcrumb */}
      <div className="max-w-[1400px] mx-auto px-5 sm:px-6 py-4">
        <Link to="/products" className="font-mono-tech text-xs text-muted-foreground hover:text-nova flex items-center gap-1">
          <ArrowRight size={14} /> کاتالوگ / <span className="text-nova">{product.code}</span>
        </Link>
      </div>

      <div className="max-w-[1400px] mx-auto px-5 sm:px-6 grid md:grid-cols-2 gap-8 lg:gap-14 pb-16">
        {/* GALLERY */}
        <div className="md:sticky md:top-24 md:self-start">
          <div ref={galleryRef} className="relative aspect-[3/4] bg-card overflow-hidden">
            <div className="absolute top-0 right-0 z-10 bg-background/70 backdrop-blur px-2 py-1 m-2">
              <span className="font-mono-tech text-[10px] text-nova tracking-wider">{product.code}</span>
            </div>
            <div className="absolute bottom-0 left-0 z-10 bg-background/70 backdrop-blur p-2 m-2">
              <WishlistButton productId={product.id} size={20} />
            </div>
            {images.length > 0 ? (
              <Image src={images[activeImg] || images[0]} alt={product.name} className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full grid place-items-center text-muted-foreground text-xs">بدون تصویر</div>
            )}
          </div>
          {images.length > 1 && (
            <div className="flex gap-2 mt-3 overflow-x-auto scrollbar-hide">
              {images.map((img, i) => (
                <button
                  key={`${img}-${i}`}
                  onClick={() => setActiveImg(i)}
                  className={`shrink-0 w-16 h-20 overflow-hidden border-2 ${activeImg === i ? 'border-nova' : 'border-transparent'}`}
                >
                  <Image src={img} alt="" className="w-full h-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* INFO */}
        <div>
          {(matchedCategory || product.categoryId || product.category) && (
            <div className="mb-2">
              <Link
                to={`/products?category=${encodeURIComponent(
                  matchedCategory?.slug || product.categoryId || product.category
                )}`}
                className="inline-flex items-center gap-1.5 font-mono-tech text-xs text-nova hover:underline tracking-wider"
              >
                {matchedCategory?.icon && <span>{matchedCategory.icon}</span>}
                <span>{matchedCategory?.name || (product.categoryId || product.category)}</span>
              </Link>
            </div>
          )}
          <h1 className="font-fa-display text-3xl sm:text-4xl mb-3">{product.name}</h1>

          <div className="flex flex-wrap items-center gap-4 mb-6">
            <div className="flex items-baseline gap-3">
              <span className="font-display text-2xl text-nova">{formatPrice(unitPrice)}</span>
              {hasSale && (
                <span className="text-sm text-muted-foreground line-through">{formatPrice(product.price)}</span>
              )}
            </div>
            {soldOut ? (
              <span className="text-xs border border-sport text-sport px-2 py-1">ناموجود</span>
            ) : (
              <span className="text-xs border border-green-500 text-green-400 px-2 py-1">
                {totalAvailable.toLocaleString('fa-IR')} عدد موجود
              </span>
            )}
          </div>

          {product.shortDescription && (
            <p className="text-sm text-muted-foreground leading-relaxed mb-6">{product.shortDescription}</p>
          )}

          {/* colors */}
          {needsColor && (
            <div className="mb-6">
              <div className="flex items-center gap-2 mb-3">
                <span className="text-xs font-bold text-muted-foreground">رنگ</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {product.colors.map((c) => {
                  const colorOut = !isColorAvailable(product, c, usesVariants ? size : null);
                  return (
                    <button
                      key={c}
                      disabled={colorOut}
                      onClick={() => handleSelectColor(c)}
                      title={colorOut ? 'این رنگ در سایز انتخابی ناموجود است' : undefined}
                      className={`h-11 px-4 text-sm border transition-all ${
                        colorOut
                          ? 'border-border text-muted-foreground/40 line-through cursor-not-allowed'
                          : color === c
                            ? 'border-nova text-nova bg-nova/10'
                            : 'border-border text-ghost hover:border-nova'
                      }`}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* sizes */}
          <div className="mb-6">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <Ruler size={14} className="text-nova" />
                <span className="text-xs font-bold text-muted-foreground">
                  سایز {hasSizes ? '*' : ''}
                </span>
              </div>
              {hasSizes && !size && !soldOut && (
                <span className="text-[11px] text-amber-300 font-bold">انتخاب سایز الزامی است</span>
              )}
            </div>
            {hasSizes ? (
              <div className="flex flex-wrap gap-2">
                {displaySizes.map((s) => {
                  const out = !isSizeAvailable(product, s, usesVariants && color ? color : null);
                  return (
                    <button
                      key={s}
                      disabled={out}
                      onClick={() => handleSelectSize(s)}
                      title={out ? 'این سایز ناموجود است' : undefined}
                      className={`min-w-[48px] h-12 px-3 font-mono-tech text-sm border transition-all ${
                        out
                          ? 'border-border text-muted-foreground/40 line-through cursor-not-allowed'
                          : size === s
                            ? 'border-nova text-nova bg-nova/10'
                            : 'border-border text-ghost hover:border-nova'
                      }`}
                    >
                      {s}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="inline-flex items-center h-11 px-4 border border-nova/50 bg-nova/10 text-nova text-xs font-bold">
                تک‌سایز (فری‌سایز)
              </div>
            )}

            {usesVariants && effectiveSize && (!needsColor || color) && (
              <p className="text-xs text-muted-foreground mt-2">
                {selectedComboStock > 0
                  ? `${selectedComboStock.toLocaleString('fa-IR')} عدد از ${color ? `رنگ ${color} / ` : ''}سایز ${effectiveSize} موجود است`
                  : `ترکیب ${color ? `${color} / ` : ''}${effectiveSize} ناموجود است`}
                {selectedVariant?.sku && (
                  <span className="font-mono-tech text-[10px] text-nova mr-2" dir="ltr">
                    ({selectedVariant.sku})
                  </span>
                )}
              </p>
            )}

            {!usesVariants && effectiveSize && stockMap && stockMap[effectiveSize] != null && (
              <p className="text-[11px] text-muted-foreground mt-2">
                {stockMap[effectiveSize].toLocaleString('fa-IR')} عدد در سایز {effectiveSize} موجود است
              </p>
            )}

            {requiresMeasurements && (
              <div className="mt-4 space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    setPendingAction(null);
                    setFinderOpen(true);
                  }}
                  className={`inline-flex items-center gap-2 h-11 px-4 border text-sm font-bold transition-colors ${
                    measurementsReady
                      ? 'border-green-500/60 text-green-300 bg-green-500/10 hover:bg-green-500/15'
                      : 'border-nova bg-nova/10 text-nova hover:bg-nova/20'
                  }`}
                >
                  <Sparkles size={16} />{' '}
                  {measurementsReady
                    ? 'ویرایش اندازه‌های عددی و پیشنهاد سایز ✓'
                    : 'پیدا کردن سایز مناسب من و ثبت اندازه‌های عددی * (الزامی)'}
                </button>
                {measurementsReady && formatMeasurements(measurements) ? (
                  <div className="text-[11px] text-green-400 border border-green-500/30 bg-green-500/5 px-3 py-2 leading-relaxed">
                    📐 اندازه‌های ثبت‌شده شما ({formatMeasurements(measurements)})
                    {suggestedSize && (
                      <>
                        {' — '}سایز پیشنهادی: <strong className="font-mono-tech text-nova">{suggestedSize}</strong>
                        {hasSizes && size !== suggestedSize && isSizeAvailable(product, suggestedSize, usesVariants && color ? color : null) && (
                          <button
                            type="button"
                            onClick={() => handleSelectSize(suggestedSize)}
                            className="mr-2 underline underline-offset-4 text-nova font-bold hover:text-ghost"
                          >
                            انتخاب سایز {suggestedSize}
                          </button>
                        )}
                      </>
                    )}
                    <span className="block text-[10px] text-muted-foreground mt-0.5">
                      این اندازه‌های عددی همراه سفارش شما برای بررسی مدیر فروشگاه در تلگرام ارسال می‌شوند.
                    </span>
                  </div>
                ) : (
                  <p className="text-[11px] text-amber-300 leading-relaxed">
                    ثبت اندازه‌های عددی شما در بخش پیشنهاد سایز پیش از ثبت سفارش الزامی است تا برای بررسی دقیق مدیر ارسال شود.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* order buttons */}
          <button
            disabled={soldOut}
            onClick={handleQuickOrder}
            className="w-full h-14 grid place-items-center bg-sport text-white font-bold clip-speed hover:scale-[1.02] transition-transform disabled:opacity-30 disabled:cursor-not-allowed"
          >
            <span className="flex items-center gap-2"><ShoppingBag size={20} /> ثبت سفارش سریع</span>
          </button>
          <button
            type="button"
            disabled={soldOut}
            onClick={handleAddToCart}
            className={`w-full h-14 mt-3 grid place-items-center border-2 font-bold clip-speed transition-all duration-300 disabled:opacity-30 disabled:cursor-not-allowed ${
              addedFeedback
                ? 'border-green-500 bg-green-500/15 text-green-400 scale-[1.01]'
                : 'border-nova text-nova hover:bg-nova/10 active:scale-[0.98]'
            }`}
          >
            <span className="flex items-center gap-2">
              {addedFeedback ? (
                <>
                  <Check size={20} className="animate-cart-badge-pop" /> به سبد خرید اضافه شد
                </>
              ) : (
                <>
                  <ShoppingCart size={20} /> افزودن به سبد خرید
                </>
              )}
            </span>
          </button>
          {selectionWarning && (
            <div className="mt-3 border border-sport/60 bg-sport/10 text-sport text-xs p-2.5 text-center font-bold">
              {selectionWarning}
            </div>
          )}

          <div className="mt-4 border border-border bg-card/40 p-3 space-y-1.5 text-[11px] text-muted-foreground leading-relaxed">
            <p className="text-nova/90 font-bold">
              فرایند ثبت سفارش: ابتدا سایز را انتخاب و درخواست را ثبت کنید؛ پس از بررسی و تأیید موجودی توسط مدیر، شماره کارت در ربات تلگرام برای شما ارسال می‌شود.
            </p>
            <p>{settings.shipping_note}</p>
            <p>{settings.payment_note}</p>
            <p>{settings.return_policy}</p>
          </div>

          {/* FABRIC DNA */}
          {product.fabric && (
            <div className="mt-8 border-t border-border pt-6">
              <div className="flex items-center gap-2 mb-2">
                <Layers size={14} className="text-nova" />
                <span className="text-xs font-bold text-muted-foreground">جنس پارچه</span>
              </div>
              <p className="text-sm text-ghost">{product.fabric}</p>
            </div>
          )}

          {/* features */}
          {product.features?.length > 0 && (
            <div className="mt-6 border-t border-border pt-6">
              <span className="text-xs font-bold text-muted-foreground">ویژگی‌ها</span>
              <ul className="mt-3 space-y-2">
                {product.features.map((f, i) => (
                  <li key={i} className="flex items-start gap-2 text-sm">
                    <Check size={16} className="text-nova shrink-0 mt-0.5" /> {f}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* full description */}
          {product.description && (
            <div className="mt-6 border-t border-border pt-6">
              <span className="text-xs font-bold text-muted-foreground">توضیحات</span>
              <p className="text-sm text-ghost leading-relaxed mt-3 whitespace-pre-line">{product.description}</p>
            </div>
          )}

          {/* size chart */}
          {(product.sizeChart || product.size_chart) && <SizeChartTable raw={product.sizeChart || product.size_chart} />}
        </div>
      </div>

      {/* RELATED */}
      {related.length > 0 && (
        <section className="max-w-[1400px] mx-auto px-5 sm:px-6 pb-16">
          <div className="font-fa-display text-xs text-nova tracking-wide mb-2">پیشنهاد برای شما</div>
          <h2 className="font-fa-display text-2xl sm:text-3xl mb-6">محصولات مرتبط</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {related.map((p, i) => <ProductCard key={p.id} product={p} index={i} />)}
          </div>
        </section>
      )}

      {/* SMART SIZE */}
      <section className="max-w-[1400px] mx-auto px-5 sm:px-6 pb-16">
        <div className="border border-border bg-card/40 p-6 sm:p-10 flex flex-col sm:flex-row items-center justify-between gap-6">
          <div>
            <div className="font-fa-display text-xs text-nova tracking-wide mb-2">پیشنهاد هوشمند سایز</div>
            <h2 className="font-fa-display text-2xl sm:text-3xl mb-2">سایز مناسب خود را دقیق پیدا کنید</h2>
            <p className="text-sm text-muted-foreground leading-relaxed max-w-xl">
              اندازه‌های بدن و میزان آزادی دلخواهتان را وارد کنید تا بر اساس جدول واقعی این محصول، بهترین سایز پیشنهاد شود.
            </p>
          </div>
          <button onClick={() => setFinderOpen(true)}
            className="shrink-0 h-14 px-6 bg-nova text-white font-bold flex items-center gap-2 clip-speed hover:scale-105 transition-transform">
            <Sparkles size={18} /> پیدا کردن سایز مناسب من
          </button>
        </div>
      </section>

      <SizeFinder
        open={finderOpen}
        onClose={() => {
          setFinderOpen(false);
          setPendingAction(null);
        }}
        product={product}
        selectedColor={color}
        initialMeasurements={measurements}
        initialFit={fit || 'normal'}
        initialSize={size}
        onConfirm={(res) => {
          setSize(res.size);
          setMeasurements(res.measurements);
          setFit(res.fit);
          setSuggestedSize(res.suggested);
          setSelectionWarning('');
          const action = pendingAction;
          setPendingAction(null);
          if (action === 'quickOrder' && (!needsColor || color) && isSizeAvailable(product, res.size, needsColor ? color : null)) {
            setDrawerOpen(true);
          } else if (action === 'addToCart' && (!needsColor || color) && isSizeAvailable(product, res.size, needsColor ? color : null)) {
            commitAddToCart({
              size: res.size,
              measurements: res.measurements,
              suggested: res.suggested,
              fit: res.fit,
            });
          }
        }}
      />

      <OrderDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        product={product}
        selectedSize={effectiveSize}
        measurements={measurements}
        fit={fit}
        initialColor={color}
        suggestedSize={suggestedSize}
        onOrderPlaced={refreshLiveProduct}
      />

      {/* Mobile sticky purchase bar (< 15% viewport height) */}
      {!soldOut && !finderOpen && !drawerOpen && (
        <div className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t border-border bg-background/95 backdrop-blur-lg px-4 py-2.5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="font-display text-base text-nova leading-tight truncate">{formatPrice(unitPrice)}</div>
            <div className="text-[10px] text-muted-foreground truncate">
              {hasSizes
                ? (size ? `سایز ${size}${color ? ` · ${color}` : ''}` : 'لطفاً سایز را انتخاب کنید')
                : `تک‌سایز${color ? ` · ${color}` : ''}`}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleAddToCart}
              className={`h-10 px-3 border text-xs font-bold whitespace-nowrap transition-all duration-300 inline-flex items-center gap-1 ${
                addedFeedback
                  ? 'border-green-500 bg-green-500/15 text-green-400'
                  : 'border-nova text-nova hover:bg-nova/10 active:scale-95'
              }`}
            >
              {addedFeedback ? (
                <>
                  <Check size={14} /> اضافه شد
                </>
              ) : (
                'افزودن به سبد'
              )}
            </button>
            <button
              type="button"
              onClick={handleQuickOrder}
              className="h-10 px-4 bg-sport text-white text-xs font-bold whitespace-nowrap clip-speed"
            >
              سفارش سریع
            </button>
          </div>
        </div>
      )}
    </div>
  );
}