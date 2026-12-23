import { useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Menu, X, Instagram } from 'lucide-react';
import { useStoreSettings } from '@/lib/useStoreSettings';
import { BRAND } from '@/lib/brand';
import TelegramIcon from '@/components/ui/TelegramIcon';
import CartButton from '@/components/CartButton';
import WishlistNavButton from '@/components/WishlistNavButton';

const NAV_LINKS = [
  { label: 'خانه', to: '/' },
  { label: 'کاتالوگ', to: '/products' },
  { label: 'مدیریت', to: '/admin' },
];

export default function Navbar() {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const location = useLocation();
  const settings = useStoreSettings();

  useEffect(() => { setOpen(false); }, [location.pathname]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 20);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [open]);

  return (
    <>
      <header
        className={`fixed top-0 inset-x-0 z-50 transition-all duration-300 ${
          scrolled ? 'bg-background/80 backdrop-blur-xl border-b border-border' : 'bg-transparent'
        }`}
      >
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link to="/" className="font-display text-xl sm:text-2xl tracking-tight select-none">
            <span className="text-nova">NOVA</span><span className="text-sport">SPORT</span>
          </Link>

          <nav className="hidden md:flex items-center gap-8">
            {NAV_LINKS.map((l) => (
              <Link
                key={l.to}
                to={l.to}
                className={`text-sm font-semibold tracking-wide transition-colors hover:text-nova ${
                  location.pathname === l.to ? 'text-nova' : 'text-ghost'
                }`}
              >
                {l.label}
              </Link>
            ))}
            {settings.instagram_url && (
              <a href={settings.instagram_url} target="_blank" rel="noreferrer" aria-label="اینستاگرام"
                className="text-ghost hover:text-nova transition-colors">
                <Instagram size={18} />
              </a>
            )}
            {(settings.telegram_channel || BRAND.telegramChannel) && (
              <a
                href={settings.telegram_channel || BRAND.telegramChannel}
                target="_blank"
                rel="noreferrer"
                aria-label="کانال تلگرام ما"
                title="عضویت در کانال تلگرام NOVA SPORT"
                className="text-ghost hover:text-nova transition-colors"
              >
                <TelegramIcon size={18} />
              </a>
            )}
          </nav>

          <div className="flex items-center gap-1">
            <WishlistNavButton />
            <CartButton />
            <button
              onClick={() => setOpen(true)}
              className="md:hidden text-ghost p-2"
              aria-label="منو"
            >
              <Menu size={26} />
            </button>
          </div>
        </div>
      </header>

      {open && (
        <div className="fixed inset-0 h-[100dvh] z-[70] bg-background/95 backdrop-blur-2xl flex flex-col animate-slide-up">
          <div className="flex items-center justify-between px-5 h-16">
            <span className="font-display text-xl">
              <span className="text-nova">NOVA</span><span className="text-sport">SPORT</span>
            </span>
            <button onClick={() => setOpen(false)} className="text-ghost p-2" aria-label="بستن">
              <X size={28} />
            </button>
          </div>
          <nav className="flex-1 flex flex-col justify-center items-center gap-2">
            {NAV_LINKS.map((l, i) => (
              <Link
                key={l.to}
                to={l.to}
                className="font-fa-display text-5xl sm:text-7xl py-3 transition-all hover:scale-105 hover:text-nova"
                style={{ animation: `slideUp 0.5s ${i * 0.08}s both` }}
              >
                {l.label}
              </Link>
            ))}
          </nav>
          <div className="flex items-center justify-center gap-8 pb-10">
            {settings.instagram_url && (
              <a href={settings.instagram_url} target="_blank" rel="noreferrer" aria-label="اینستاگرام" className="text-ghost hover:text-nova"><Instagram size={24} /></a>
            )}
            {(settings.telegram_channel || BRAND.telegramChannel) && (
              <a
                href={settings.telegram_channel || BRAND.telegramChannel}
                target="_blank"
                rel="noreferrer"
                aria-label="کانال تلگرام ما"
                className="inline-flex items-center gap-2 text-ghost hover:text-nova text-sm font-bold"
              >
                <TelegramIcon size={22} />
                <span>کانال تلگرام ما</span>
              </a>
            )}
          </div>
        </div>
      )}
    </>
  );
}