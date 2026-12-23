import { useEffect, useState } from 'react';
import { ShoppingCart } from 'lucide-react';
import { useCart } from '@/lib/CartContext';

export default function CartButton() {
  const { count, setOpen, pulseTick, lastAdded } = useCart();
  const [animating, setAnimating] = useState(false);
  const [deltaLabel, setDeltaLabel] = useState('');

  useEffect(() => {
    if (!pulseTick) return undefined;

    setAnimating(false);
    const startId = requestAnimationFrame(() => setAnimating(true));

    if (lastAdded && lastAdded.addedQty > 0) {
      setDeltaLabel(`+${lastAdded.addedQty.toLocaleString('fa-IR')}`);
    } else {
      setDeltaLabel('');
    }

    const timer = setTimeout(() => {
      setAnimating(false);
      setDeltaLabel('');
    }, 950);

    return () => {
      cancelAnimationFrame(startId);
      clearTimeout(timer);
    };
  }, [pulseTick]);

  return (
    <button
      type="button"
      data-cart-button="true"
      onClick={() => setOpen(true)}
      className={`relative text-ghost hover:text-nova transition-colors p-2 focus:outline-none ${
        animating ? 'text-nova' : ''
      }`}
      aria-label={`سبد خرید (${count.toLocaleString('fa-IR')} کالا)`}
    >
      {/* Expanding ripple rings on add */}
      {animating && (
        <span
          key={`ripple-${pulseTick}`}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-full border-2 border-nova animate-cart-ripple"
        />
      )}

      <span
        key={`icon-${pulseTick}`}
        className={`inline-flex items-center justify-center ${animating ? 'animate-cart-bounce' : ''}`}
      >
        <ShoppingCart size={22} />
      </span>

      {count > 0 && (
        <span
          key={`badge-${pulseTick}`}
          className={`absolute -top-0.5 -left-0.5 min-w-[20px] h-[20px] px-1 rounded-full bg-sport text-white text-[10px] font-bold grid place-items-center tabular-nums shadow-md overflow-hidden ${
            animating ? 'animate-cart-badge-pop' : ''
          }`}
        >
          <span
            key={`num-${count}`}
            className={`inline-block leading-none ${animating ? 'animate-cart-number-roll' : ''}`}
          >
            {count.toLocaleString('fa-IR')}
          </span>
        </span>
      )}

      {/* Floating +N indicator */}
      {animating && deltaLabel && (
        <span
          key={`delta-${pulseTick}`}
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 -top-1 text-xs font-black text-nova bg-background/90 border border-nova/50 px-1.5 py-0.5 rounded-full shadow-lg animate-cart-delta whitespace-nowrap tabular-nums"
        >
          {deltaLabel}
        </span>
      )}
    </button>
  );
}