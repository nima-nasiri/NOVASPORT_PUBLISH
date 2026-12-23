import * as React from "react";
import { cn } from "@/lib/utils";

const NO_IMAGE_SVG = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800"><rect width="600" height="800" fill="#12141a"/><rect x="24" y="24" width="552" height="752" fill="none" stroke="#252936" stroke-width="2"/><text x="300" y="392" text-anchor="middle" fill="#6b7280" font-family="Vazirmatn, sans-serif" font-size="22">بدون تصویر</text><text x="300" y="428" text-anchor="middle" fill="#4b5563" font-family="sans-serif" font-size="14" letter-spacing="2">NOVA SPORT</text></svg>`
)}`;

function isSafeImageSrc(src) {
  if (typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (trimmed === NO_IMAGE_SVG) return true;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  return false;
}

function optimizeCloudinaryUrl(src) {
  try {
    const u = new URL(src);
    if (u.hostname !== "res.cloudinary.com") return src;
    if (u.pathname.includes("/image/upload/") && !u.pathname.includes("/image/upload/f_auto")) {
      u.pathname = u.pathname.replace("/image/upload/", "/image/upload/f_auto,q_auto/");
      return u.toString();
    }
    return src;
  } catch {
    return src;
  }
}

/**
 * @typedef {Object} NovaImageProps
 * @property {string} [src]
 * @property {'fill' | 'fit'} [fittingType]
 * @property {string} [className]
 * @property {string} [alt]
 * @property {React.ReactEventHandler<HTMLImageElement>} [onError]
 * @property {number | string} [width]
 * @property {number | string} [height]
 * @property {string} [aria-hidden]
 * @property {'eager' | 'lazy'} [loading]
 */

/**
 * Independent Image component (zero Base44/Wix CDN dependency).
 * Supports Cloudflare R2 / CDN HTTPS URLs, legacy Cloudinary automatic format/quality optimization, and clean local fallback.
 * @type {React.ForwardRefExoticComponent<NovaImageProps & React.ImgHTMLAttributes<HTMLImageElement> & React.RefAttributes<HTMLImageElement>>}
 */
const Image = React.forwardRef(
  ({ src, fittingType = "fill", className, alt = "", onError, ...props }, ref) => {
    const [failed, setFailed] = React.useState(false);

    React.useEffect(() => {
      setFailed(false);
    }, [src]);

    const safeInput = isSafeImageSrc(src) ? src.trim() : "";
    const resolvedSrc = !safeInput || failed ? NO_IMAGE_SVG : optimizeCloudinaryUrl(safeInput);

    return (
      <img
        ref={ref}
        src={resolvedSrc}
        alt={alt}
        loading="lazy"
        decoding="async"
        className={cn(
          fittingType === "fit" ? "object-contain" : "object-cover",
          className
        )}
        data-empty-image={!src || failed ? "true" : undefined}
        onError={(e) => {
          if (!failed) setFailed(true);
          onError?.(e);
        }}
        {...props}
      />
    );
  }
);
Image.displayName = "Image";

export { Image };
export default Image;
