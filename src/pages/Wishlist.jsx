import { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { productsService } from '@/services/products';
import ProductCard from '@/components/ProductCard';
import { useWishlist } from '@/lib/WishlistContext';
import { Heart, AlertTriangle, RefreshCw } from 'lucide-react';
import { useSeo } from '@/lib/useSeo';

export default function Wishlist() {
  const { ids } = useWishlist();

  useSeo({ title: 'علاقه‌مندی‌ها', noindex: true });
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    document.title = 'علاقه‌مندی‌ها — NOVA SPORT';
  }, []);

  const loadWishlist = useCallback(async () => {
    if (!ids.length) {
      setProducts([]);
      setError('');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const items = await productsService.getProductsByIds(ids);
      setProducts(ids.map((id) => items.find((p) => p.id === id)).filter(Boolean));
    } catch {
      setProducts([]);
      setError('امکان بارگذاری فهرست علاقه‌مندی‌ها وجود ندارد. لطفاً دوباره تلاش کنید.');
    } finally {
      setLoading(false);
    }
  }, [ids]);

  useEffect(() => {
    loadWishlist();
  }, [loadWishlist]);

  return (
    <div className="pt-20">
      <div className="max-w-[1400px] mx-auto px-5 sm:px-6 py-10">
        <div className="font-fa-display text-xs text-sport tracking-wide mb-2">فهرست انتخابی شما</div>
        <h1 className="font-display text-5xl sm:text-6xl">علاقه‌مندی‌ها</h1>
      </div>

      <div className="max-w-[1400px] mx-auto px-5 sm:px-6 pb-16">
        {loading ? (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="aspect-[3/4] bg-card animate-pulse" />
            ))}
          </div>
        ) : error ? (
          <div className="text-center py-20 border border-sport/50 bg-card/40 px-5">
            <AlertTriangle size={28} className="text-sport mx-auto mb-3" />
            <p className="text-sm text-ghost mb-4">{error}</p>
            <button
              onClick={loadWishlist}
              className="h-11 px-5 border border-nova text-nova text-xs font-bold inline-flex items-center gap-2 hover:bg-nova/10"
            >
              <RefreshCw size={14} /> تلاش مجدد
            </button>
          </div>
        ) : products.length === 0 ? (
          <div className="text-center py-24 border border-border bg-card/40">
            <Heart size={28} className="mx-auto text-muted-foreground mb-4" />
            <p className="font-fa-display text-sm text-ghost">فهرست علاقه‌مندی‌های شما خالی است</p>
            <p className="text-xs text-muted-foreground mt-2 mb-6">
              محصولی را با آیکن قلب ذخیره کنید تا بعداً راحت پیدایش کنید.
            </p>
            <Link to="/products" className="inline-grid place-items-center h-11 px-5 bg-nova text-white font-bold hover:scale-[1.02] transition-transform">
              دیدن کاتالوگ
            </Link>
          </div>
        ) : (
          <>
            <div className="font-mono-tech text-xs text-muted-foreground mb-4">{products.length} محصول ذخیره‌شده</div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {products.map((p, i) => <ProductCard key={p.id} product={p} index={i} />)}
            </div>
          </>
        )}
      </div>
    </div>
  );
}