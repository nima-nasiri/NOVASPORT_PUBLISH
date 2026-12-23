import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowRight, ShoppingBag } from 'lucide-react';
import { useSeo } from '@/lib/useSeo';

export default function PageNotFound() {
  useSeo({ title: 'صفحه پیدا نشد (404)', noindex: true });
  const location = useLocation();

  return (
    <div dir="rtl" className="min-h-screen bg-background text-ghost flex items-center justify-center px-6 py-16">
      <div className="max-w-md w-full text-center space-y-6 border border-border bg-card/30 p-10">
        <div className="font-display text-7xl text-sport leading-none">404</div>
        <div className="h-px w-16 bg-nova mx-auto" />
        <div className="space-y-2">
          <h1 className="font-fa-display text-2xl">صفحه مورد نظر پیدا نشد</h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            نشانی <span className="font-mono-tech text-ghost/80 ltr inline-block">{location.pathname}</span> در فروشگاه NOVA SPORT وجود ندارد یا جابه‌جا شده است.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
          <Link
            to="/"
            className="w-full sm:w-auto h-11 px-6 bg-sport text-white font-bold text-sm flex items-center justify-center gap-2 clip-speed"
          >
            <ArrowRight size={16} /> صفحه اصلی
          </Link>
          <Link
            to="/products"
            className="w-full sm:w-auto h-11 px-6 border border-border text-ghost text-sm flex items-center justify-center gap-2 hover:border-nova transition-colors"
          >
            <ShoppingBag size={16} /> مشاهده محصولات
          </Link>
        </div>
      </div>
    </div>
  );
}