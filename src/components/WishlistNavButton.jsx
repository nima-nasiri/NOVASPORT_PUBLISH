import { Link } from 'react-router-dom';
import { Heart } from 'lucide-react';
import { useWishlist } from '@/lib/WishlistContext';

export default function WishlistNavButton() {
  const { count } = useWishlist();

  return (
    <Link
      to="/wishlist"
      className="relative text-ghost hover:text-sport transition-colors p-2"
      aria-label="علاقه‌مندی‌ها"
    >
      <Heart size={22} />
      {count > 0 && (
        <span className="absolute -top-0.5 -left-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-nova text-white text-[10px] font-mono-tech grid place-items-center">
          {count}
        </span>
      )}
    </Link>
  );
}