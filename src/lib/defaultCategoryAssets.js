import catLeggingsImg from '@/assets/images/cat_leggings_1797674487140.jpg';
import catSportsBraImg from '@/assets/images/cat_sports_bra_1797674487274.jpg';
import catSportsSetImg from '@/assets/images/cat_sports_set_1797674488310.jpg';
import catSweatshirtImg from '@/assets/images/cat_sweatshirt_1797674488057.jpg';
import catTshirtImg from '@/assets/images/cat_tshirt_1797674488223.jpg';
import catTankTopImg from '@/assets/images/cat_tank_top_1797678128134.jpg';
import catShortsImg from '@/assets/images/cat_shorts_1797674488122.jpg';

const IMAGE_BY_KEY = {
  legging: catLeggingsImg,
  leggings: catLeggingsImg,
  lag: catLeggingsImg,
  lak: catLeggingsImg,
  'sports-bra': catSportsBraImg,
  bra: catSportsBraImg,
  'sports-set': catSportsSetImg,
  set: catSportsSetImg,
  sweatshirt: catSweatshirtImg,
  hoodie: catSweatshirtImg,
  tshirt: catTshirtImg,
  'tshirt-top': catTshirtImg,
  't-shirt': catTshirtImg,
  top: catTankTopImg,
  tank: catTankTopImg,
  'tank-top': catTankTopImg,
  tanktop: catTankTopImg,
  shorts: catShortsImg,
  short: catShortsImg,
};

function normalizeFaKey(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[\u200c\s_-]+/g, '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک');
}

function matchVisualFromText(category) {
  const slug = String(category?.slug || '').trim().toLowerCase();
  const id = String(category?.id || '').trim().toLowerCase();
  const normName = normalizeFaKey(category?.name);

  if (
    category?.isOther ||
    slug === 'other' ||
    id === '__other__' ||
    normName === 'سایر' ||
    normName === 'بقیه' ||
    normName === 'دیگر' ||
    normName === '...' ||
    normName === '…'
  ) {
    return { type: 'other_dots', key: 'other' };
  }

  // Exact slug / ID hits first
  if (slug && IMAGE_BY_KEY[slug]) return { type: 'image', src: IMAGE_BY_KEY[slug], key: slug };
  if (id && IMAGE_BY_KEY[id]) return { type: 'image', src: IMAGE_BY_KEY[id], key: id };

  // Persian name matching (including common typo "لک" for "لگ")
  if (
    normName.includes('نیمتنه') ||
    normName.includes('سوتین') ||
    slug.includes('bra')
  ) {
    return { type: 'image', src: catSportsBraImg, key: 'sports-bra' };
  }
  if (normName.includes('شلوارک') || normName.includes('شورتک') || normName.includes('شورت') || slug.includes('short')) {
    return { type: 'image', src: catShortsImg, key: 'shorts' };
  }
  if (
    normName.includes('لگ') ||
    normName === 'لک' ||
    normName.startsWith('لکورزشی') ||
    normName.includes('لگینگ') ||
    normName.includes('ساپورت') ||
    slug.includes('legging')
  ) {
    return { type: 'image', src: catLeggingsImg, key: 'legging' };
  }
  if (
    normName.includes('سوییشرت') ||
    normName.includes('سویشرت') ||
    normName.includes('هودی') ||
    normName.includes('دورس') ||
    slug.includes('sweatshirt') ||
    slug.includes('hoodie')
  ) {
    return { type: 'image', src: catSweatshirtImg, key: 'sweatshirt' };
  }
  if (normName.includes('تیشرت') || slug.includes('tshirt') || slug.includes('t-shirt')) {
    return { type: 'image', src: catTshirtImg, key: 'tshirt' };
  }
  if (normName === 'ست' || normName.includes('ستورزشی') || normName.includes('ستباشگاهی') || slug.includes('set')) {
    return { type: 'image', src: catSportsSetImg, key: 'sports-set' };
  }
  if (normName === 'تاپ' || normName.includes('تاپورزشی') || slug.includes('tank') || slug === 'top') {
    return { type: 'image', src: catTankTopImg, key: 'top' };
  }

  return null;
}

/**
 * Resolves the best visual representation for a category:
 * 1) Admin-uploaded HTTPS image URL (Cloudinary)
 * 2) Minimalist "..." tile for the "سایر" / other bucket
 * 3) Matched studio photography from defaultCategoryAssets (all 7 defaults including typo "لک")
 * 4) Admin-selected emoji icon (if set)
 * 5) Clean default fallback icon indicator
 */
export function resolveCategoryVisual(category) {
  const uploaded = typeof category?.image === 'string' ? category.image.trim() : '';
  if (uploaded && (/^https?:\/\//i.test(uploaded) || (uploaded.startsWith('/') && !uploaded.startsWith('//')))) {
    return { type: 'image', src: uploaded, isCustomUpload: true };
  }

  const matched = matchVisualFromText(category);
  if (matched) return { ...matched, isCustomUpload: false };

  const icon = typeof category?.icon === 'string' ? category.icon.trim() : '';
  if (icon) return { type: 'emoji', icon };

  return { type: 'placeholder' };
}

export const DEFAULT_CATEGORY_OPTIONS = [
  { name: 'لگ', slug: 'legging' },
  { name: 'نیم‌تنه', slug: 'sports-bra' },
  { name: 'ست', slug: 'sports-set' },
  { name: 'سوییشرت', slug: 'sweatshirt' },
  { name: 'تیشرت', slug: 'tshirt' },
  { name: 'تاپ', slug: 'top' },
  { name: 'شلوارک', slug: 'shorts' },
];

export const OTHER_CATEGORY_OPTION = {
  name: 'سایر',
  slug: 'other',
  isOther: true,
};
