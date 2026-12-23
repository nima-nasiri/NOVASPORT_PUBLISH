import { useEffect, useState } from 'react';
import { CheckCircle2, ShoppingBag, X, AlertCircle } from 'lucide-react';
import { useCart } from '@/lib/CartContext';
import { Image } from '@/components/ui/image';
import { formatPrice } from '@/lib/brand';

function prefersReducedMotion() {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Global cart add feedback layer:
 * 1) Parabolic fly-to-cart thumbnail animation from clicked button/image to header CartButton.
 * 2) Sleek confirmation toast with live dynamic counter & one-tap "مشاهده سبد خرید".
 */
export default function CartAddEffects() {
  const { lastAdded, clearLastAdded, setOpen, count, open } = useCart();
  const [flyers, setFlyers] = useState([]);

  useEffect(() => {
    if (!lastAdded || lastAdded.addedQty <= 0) return;
    if (prefersReducedMotion()) return;
    if (!lastAdded.originRect) return;

    const cartBtns = Array.from(document.querySelectorAll('[data-cart-button="true"]'));
    const targetBtn =
      cartBtns.find((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }) || null;

    if (!targetBtn) return;

    const from = lastAdded.originRect;
    const to = targetBtn.getBoundingClientRect();
    const startX = from.left + from.width / 2;
    const startY = from.top + from.height / 2;
    const endX = to.left + to.width / 2;
    const endY = to.top + to.height / 2;
    const flyerId = lastAdded.id;

    setFlyers((prev) => [
      ...prev,
      {
        id: flyerId,
        image: lastAdded.image,
        name: lastAdded.name,
        startX,
        startY,
        endX,
        endY,
      },
    ]);

    const cleanup = setTimeout(() => {
      setFlyers((prev) => prev.filter((f) => f.id !== flyerId));
    }, 850);

    return () => clearTimeout(cleanup);
  }, [lastAdded?.id]);

  return (
    <>
      {/* Flying thumbnail particles */}
      {flyers.map((fly) => (
        <FlyingThumbnail
          key={fly.id}
          fly={fly}
          onDone={() => setFlyers((prev) => prev.filter((f) => f.id !== fly.id))}
        />
      ))}

      {/* Sleek dynamic confirmation toast */}
      {lastAdded && !open && (
        <div
          key={`toast-${lastAdded.id}`}
          role="status"
          aria-live="polite"
          className="fixed top-[72px] left-4 right-4 sm:right-auto sm:w-[340px] z-[85] border border-nova/60 bg-background/95 backdrop-blur-md shadow-[0_14px_40px_rgba(0,0,0,0.65)] overflow-hidden animate-cart-toast"
        >
          <div className="p-3 flex items-center gap-3">
            <div className="w-12 h-14 bg-card border border-border overflow-hidden shrink-0 grid place-items-center">
              {lastAdded.image ? (
                <Image src={lastAdded.image} alt={lastAdded.name} className="w-full h-full object-cover" />
              ) : (
                <ShoppingBag size={18} className="text-nova" />
              )}
            </div>

            <div className="flex-1 min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs font-bold">
                {lastAdded.clampedAtMax ? (
                  <>
                    <AlertCircle size={14} className="text-amber-400 shrink-0" />
                    <span className="text-amber-300 truncate">حداکثر موجودی در سبد است</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={14} className="text-green-400 shrink-0" />
                    <span className="text-green-400 truncate">به سبد خرید اضافه شد</span>
                  </>
                )}
              </div>
              <div className="text-xs font-bold text-ghost truncate">{lastAdded.name}</div>
              <div className="flex flex-wrap items-center gap-x-2 text-[10px] text-muted-foreground">
                <span>سایز {lastAdded.size}</span>
                {lastAdded.color && <span>· {lastAdded.color}</span>}
                {lastAdded.price > 0 && (
                  <span className="text-nova font-mono-tech tabular-nums">{formatPrice(lastAdded.price)}</span>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={clearLastAdded}
              className="w-7 h-7 grid place-items-center text-muted-foreground hover:text-ghost shrink-0 self-start"
              aria-label="بستن اعلان"
            >
              <X size={15} />
            </button>
          </div>

          <div className="px-3 pb-2.5 flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground tabular-nums">
              شمارنده سبد:{' '}
              <strong className="text-nova font-black inline-block animate-cart-number-roll">
                {count.toLocaleString('fa-IR')}
              </strong>{' '}
              کالا
            </span>
            <button
              type="button"
              onClick={() => {
                clearLastAdded();
                setOpen(true);
              }}
              className="h-8 px-3 bg-nova text-white text-[11px] font-bold hover:opacity-90 transition-opacity whitespace-nowrap clip-speed"
            >
              مشاهده سبد خرید
            </button>
          </div>

          {/* Shrinking timer bar */}
          <div className="h-[3px] w-full bg-border/60 overflow-hidden">
            <div className="h-full w-full bg-gradient-to-l from-nova to-sport animate-cart-progress" />
          </div>
        </div>
      )}
    </>
  );
}

function FlyingThumbnail({ fly, onDone }) {
  useEffect(() => {
    const el = document.getElementById(`nova-fly-${fly.id}`);
    if (!el || typeof el.animate !== 'function') {
      onDone();
      return;
    }

    const dx = fly.endX - fly.startX;
    const dy = fly.endY - fly.startY;
    const arcPeakY = Math.min(0, dy) - 90;

    const anim = el.animate(
      [
        {
          transform: 'translate3d(0px, 0px, 0px) scale(1)',
          opacity: 1,
        },
        {
          transform: `translate3d(${dx * 0.45}px, ${arcPeakY * 0.65}px, 0px) scale(0.85) rotate(-14deg)`,
          opacity: 0.96,
          offset: 0.48,
        },
        {
          transform: `translate3d(${dx}px, ${dy}px, 0px) scale(0.22) rotate(12deg)`,
          opacity: 0.15,
        },
      ],
      {
        duration: 640,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'forwards',
      }
    );

    anim.onfinish = () => onDone();
    anim.oncancel = () => onDone();

    return () => anim.cancel();
  }, [fly]);

  return (
    <div
      id={`nova-fly-${fly.id}`}
      aria-hidden="true"
      className="fixed z-[95] pointer-events-none rounded-md overflow-hidden border-2 border-nova shadow-[0_0_24px_rgba(0,87,255,0.65)] bg-card"
      style={{
        left: `${fly.startX - 26}px`,
        top: `${fly.startY - 26}px`,
        width: '52px',
        height: '52px',
        willChange: 'transform, opacity',
      }}
    >
      {fly.image ? (
        <img src={fly.image} alt="" className="w-full h-full object-cover" />
      ) : (
        <div className="w-full h-full grid place-items-center bg-nova text-white">
          <ShoppingBag size={20} />
        </div>
      )}
    </div>
  );
}
