import { Tag } from 'lucide-react';
import { Image } from '@/components/ui/image';
import { resolveCategoryVisual } from '@/lib/defaultCategoryAssets';

function OtherDotsArtwork({ className = '' }) {
  return (
    <div
      className={`w-full h-full bg-[#10141e] grid place-items-center relative overflow-hidden ${className}`}
      aria-hidden="true"
    >
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_28%_35%,rgba(0,87,255,0.28),transparent_62%),radial-gradient(circle_at_72%_65%,rgba(255,0,60,0.24),transparent_62%)]" />
      <div className="relative z-10 flex items-center gap-2">
        <span className="w-2.5 h-2.5 bg-nova shadow-[0_0_10px_rgba(0,87,255,0.75)]" />
        <span className="w-2.5 h-2.5 bg-ghost/90" />
        <span className="w-2.5 h-2.5 bg-sport shadow-[0_0_10px_rgba(255,0,60,0.75)]" />
      </div>
    </div>
  );
}

export default function CategoryVisual({
  category,
  className = '',
  imgClassName = 'w-full h-full object-cover',
  width,
}) {
  const visual = resolveCategoryVisual(category);

  if (visual.type === 'image') {
    return (
      <div className={`bg-[#10141e] overflow-hidden ${className}`}>
        <Image
          src={visual.src}
          alt={category?.name || ''}
          width={width}
          className={imgClassName}
        />
      </div>
    );
  }

  if (visual.type === 'other_dots') {
    return (
      <div className={`overflow-hidden ${className}`}>
        <OtherDotsArtwork />
      </div>
    );
  }

  if (visual.type === 'emoji') {
    return (
      <div className={`grid place-items-center bg-card/60 ${className}`}>
        <span className="text-2xl leading-none">{visual.icon}</span>
      </div>
    );
  }

  return (
    <div className={`grid place-items-center bg-card/60 ${className}`}>
      <Tag size={20} className="text-nova/80" />
    </div>
  );
}
