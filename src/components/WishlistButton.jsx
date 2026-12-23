import { Heart } from 'lucide-react';
import { useWishlist } from '@/lib/WishlistContext';

export default function WishlistButton({ productId, size = 18, className = '' }) {
  const { has, toggle } = useWishlist();
  const active = has(productId);

  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        toggle(productId);
      }}
      aria-label={active ? 'حذف از علاقه‌مندی‌ها' : 'افزودن به علاقه‌مندی‌ها'}
      className={`grid place-items-center transition-colors ${className}`}
    >
      <Heart
        size={size}
        className={active ? 'fill-sport text-sport' : 'text-ghost hover:text-sport'}
      />
    </button>
  );
}