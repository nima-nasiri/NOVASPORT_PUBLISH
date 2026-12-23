import { Link } from 'react-router-dom';
import { Image } from '@/components/ui/image';
import { formatPrice } from '@/lib/brand';
import WishlistButton from '@/components/WishlistButton';
import { totalStock } from '@/lib/sizeEngine';

const COLOR_MAP = {
  مشکی: '#14161a',
  سیاه: '#14161a',
  black: '#14161a',
  سفید: '#f5f5f5',
  white: '#f5f5f5',
  آبی: '#1d6bff',
  'آبی کاربنی': '#0047ff',
  'آبی نفتی': '#123456',
  'آبی آسمانی': '#5bb8ff',
  blue: '#1d6bff',
  سرمه‌ای: '#162447',
  سرمه: '#162447',
  navy: '#162447',
  قرمز: '#e6193c',
  زرشکی: '#7a1026',
  red: '#e6193c',
  طوسی: '#8b93a1',
  خاکستری: '#6e7685',
  ذغالی: '#30343d',
  'نوک مدادی': '#3c4049',
  gray: '#8b93a1',
  grey: '#8b93a1',
  سبز: '#1f8a5b',
  یشمی: '#155e43',
  زیتونی: '#5c6b3a',
  پسته‌ای: '#93c572',
  green: '#1f8a5b',
  صورتی: '#ec6ea3',
  کالباسی: '#d98a8c',
  pink: '#ec6ea3',
  بنفش: '#6d3fb8',
  یاسی: '#b497d6',
  بادمجانی: '#4a234d',
  purple: '#6d3fb8',
  کرم: '#e6d5bc',
  بژ: '#cbb38f',
  شیری: '#f0ead6',
  beige: '#cbb38f',
  قهوه‌ای: '#6b4226',
  شکلاتی: '#4b2e1e',
  نسکافه‌ای: '#9c785c',
  brown: '#6b4226',
  خردلی: '#c89b1e',
  زرد: '#e5c100',
  yellow: '#e5c100',
  نارنجی: '#f06a1a',
  orange: '#f06a1a',
  فیروزه‌ای: '#1fb6b8',
  turquoise: '#1fb6b8',
};

function resolveSwatchHex(rawColor) {
  const normalized = String(rawColor || '').trim().toLowerCase();
  if (!normalized) return null;
  if (COLOR_MAP[normalized]) return COLOR_MAP[normalized];
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(normalized)) return normalized;
  for (const [key, hex] of Object.entries(COLOR_MAP)) {
    if (normalized.includes(key)) return hex;
  }
  return null;
}

export default function ProductCard({ product, index = 0 }) {
  const stock = totalStock(product);
  const soldOut = stock <= 0;
  const lowStock = !soldOut && stock > 0 && stock <= 3;

  const basePrice = Number(product.price || 0);
  const salePrice = Number(product.salePrice ?? product.sale_price);
  const hasSale = Number.isFinite(salePrice) && salePrice > 0 && salePrice < basePrice;
  const discountPct = hasSale && basePrice > 0 ? Math.round(((basePrice - salePrice) / basePrice) * 100) : 0;

  const primaryImage = product.images?.[0] || product.imageAssets?.[0]?.url || '';
  const secondaryImage = product.images?.[1] || product.imageAssets?.[1]?.url || '';
  const hasHoverImage = Boolean(secondaryImage && secondaryImage !== primaryImage);

  const colors = Array.isArray(product.colors) ? product.colors.filter(Boolean) : [];
  const visibleColors = colors.slice(0, 5);
  const extraColorCount = Math.max(0, colors.length - visibleColors.length);
  const isNew = Boolean(product.isNew || product.is_new);

  return (
    <Link
      to={`/product/${product.id}`}
      className="group block pulse-hover"
      style={{ animation: `slideUp 0.5s ${index * 0.06}s both` }}
    >
      <div className="relative overflow-hidden bg-card aspect-[3/4]">
        {/* product code tag */}
        {product.code && (
          <div className="absolute top-0 right-0 z-20 bg-background/75 backdrop-blur px-2 py-1 m-2">
            <span className="font-mono-tech text-[10px] text-nova tracking-wider">
              {product.code}
            </span>
          </div>
        )}

        {/* top-left discount / new tags */}
        {(discountPct > 0 || isNew) && (
          <div className="absolute top-0 left-0 z-20 flex flex-col items-start gap-1 m-2">
            {discountPct > 0 && (
              <span className="bg-sport px-2 py-0.5 text-[10px] font-bold text-white tabular-nums tracking-tight">
                −{discountPct.toLocaleString('fa-IR')}٪
              </span>
            )}
            {isNew && (
              <span className="bg-nova px-2 py-0.5 text-[10px] font-bold text-white">
                جدید
              </span>
            )}
          </div>
        )}

        {/* wishlist button */}
        <div className="absolute bottom-0 left-0 z-20 bg-background/75 backdrop-blur p-2 m-2">
          <WishlistButton productId={product.id} />
        </div>

        {/* low-stock indicator */}
        {lowStock && (
          <div className="absolute bottom-0 right-0 z-20 bg-background/80 backdrop-blur border border-sport/60 px-2 py-1 m-2">
            <span className="text-[10px] font-bold text-sport tabular-nums">
              تنها {stock.toLocaleString('fa-IR')} عدد
            </span>
          </div>
        )}

        {/* sold out overlay */}
        {soldOut && (
          <div className="absolute inset-0 z-10 bg-background/65 grid place-items-center">
            <span className="text-sm font-bold border border-sport text-sport px-4 py-1 bg-background/60">
              ناموجود
            </span>
          </div>
        )}

        {primaryImage ? (
          <>
            <Image
              src={primaryImage}
              alt={product.name}
              className={`w-full h-full object-cover transition-all duration-500 ${
                hasHoverImage
                  ? 'group-hover:opacity-0 group-hover:scale-105'
                  : 'group-hover:scale-105'
              }`}
            />
            {hasHoverImage && (
              <Image
                src={secondaryImage}
                alt=""
                aria-hidden="true"
                className="absolute inset-0 w-full h-full object-cover opacity-0 transition-all duration-500 group-hover:opacity-100 group-hover:scale-105 pointer-events-none"
              />
            )}
          </>
        ) : (
          <div className="w-full h-full grid place-items-center text-muted-foreground text-xs">
            بدون تصویر
          </div>
        )}
      </div>

      <div className="pt-3 px-1">
        <h3 className="text-sm font-bold text-ghost truncate group-hover:text-nova transition-colors">
          {product.name}
        </h3>
        <div className="flex items-center justify-between gap-2 mt-1.5">
          {visibleColors.length > 0 ? (
            <div
              className="flex items-center gap-1 min-w-0"
              title={colors.join('، ')}
              aria-label={`رنگ‌بندی: ${colors.join('، ')}`}
            >
              {visibleColors.map((c) => {
                const hex = resolveSwatchHex(c);
                return (
                  <span
                    key={c}
                    title={c}
                    className="w-2.5 h-2.5 shrink-0 ring-1 ring-white/25 inline-block"
                    style={hex ? { backgroundColor: hex } : { backgroundColor: '#4b5563' }}
                  />
                );
              })}
              {extraColorCount > 0 && (
                <span className="text-[10px] text-muted-foreground tabular-nums mr-0.5">
                  +{extraColorCount.toLocaleString('fa-IR')}
                </span>
              )}
            </div>
          ) : (
            <span className="font-mono-tech text-[11px] text-muted-foreground truncate">
              {product.code}
            </span>
          )}

          <div className="flex items-center gap-2 shrink-0 tabular-nums">
            {hasSale && (
              <span className="text-[11px] text-muted-foreground line-through">
                {formatPrice(basePrice)}
              </span>
            )}
            <span className={`text-sm font-bold ${hasSale ? 'text-sport' : 'text-nova'}`}>
              {formatPrice(hasSale ? salePrice : basePrice)}
            </span>
          </div>
        </div>
      </div>
    </Link>
  );
}