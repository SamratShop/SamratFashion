export const DEFAULT_CATEGORY_FOCUS = 50;
export const DEFAULT_CATEGORY_ZOOM = 1;
export const MIN_CATEGORY_ZOOM = 0.5;
export const MAX_CATEGORY_ZOOM = 3;

/**
 * Clamps a numeric focal-point coordinate to the valid [0, 100] percentage range.
 * Falls back to 50 when the value is missing or non-finite.
 */
export function clampFocusPercent(
  value?: number | null,
  fallback = DEFAULT_CATEGORY_FOCUS
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(100, Math.max(0, value));
}

/**
 * Clamps category image zoom to [0.5, 3] rounded to 2 decimal places.
 * Falls back to 1 when missing or non-finite.
 */
export function clampCategoryZoom(
  value?: number | null,
  fallback = DEFAULT_CATEGORY_ZOOM
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  const clamped = Math.min(MAX_CATEGORY_ZOOM, Math.max(MIN_CATEGORY_ZOOM, value));
  return Math.round(clamped * 100) / 100;
}

/**
 * Normalizes optional category focal-point coordinates into clamped X/Y percentages.
 */
export function getCategoryFocalPoint(
  imageFocusX?: number | null,
  imageFocusY?: number | null
): { x: number; y: number } {
  return {
    x: clampFocusPercent(imageFocusX, DEFAULT_CATEGORY_FOCUS),
    y: clampFocusPercent(imageFocusY, DEFAULT_CATEGORY_FOCUS),
  };
}

/**
 * Formats category focal-point coordinates into a CSS `object-position` string.
 */
export function getCategoryObjectPosition(
  imageFocusX?: number | null,
  imageFocusY?: number | null
): string {
  const { x, y } = getCategoryFocalPoint(imageFocusX, imageFocusY);
  return `${x}% ${y}%`;
}

/**
 * Computes inline image styles (`objectPosition` and optional zoom `transform`)
 * so Admin circular preview and Shop tiles render identically.
 */
export function getCategoryImageStyle(
  imageFocusX?: number | null,
  imageFocusY?: number | null,
  imageZoom?: number | null
): {
  objectFit: "cover" | "contain";
  objectPosition: string;
  transform?: string;
  transformOrigin?: string;
} {
  const position = getCategoryObjectPosition(imageFocusX, imageFocusY);
  const zoom = clampCategoryZoom(imageZoom, DEFAULT_CATEGORY_ZOOM);
  if (zoom === DEFAULT_CATEGORY_ZOOM) {
    return {
      objectFit: "cover",
      objectPosition: position,
    };
  }
  if (zoom < DEFAULT_CATEGORY_ZOOM) {
    return {
      objectFit: "contain",
      objectPosition: position,
      transform: `scale(${zoom})`,
      transformOrigin: "50% 50%",
    };
  }
  return {
    objectFit: "cover",
    objectPosition: position,
    transform: `scale(${zoom})`,
    transformOrigin: position,
  };
}

/**
 * Returns the 2-character uppercase initials fallback for categories without an image,
 * matching Admin CategoryThumbnail behavior (e.g. "Men's Safari Jacket" -> "ME").
 */
export function getCategoryInitials(
  name?: string | null,
  fallback = "CA"
): string {
  const trimmed = (name || "").trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, 2).toUpperCase();
}

/**
 * Checks whether a category image URL uses a supported HTTP(S) or root-relative path.
 */
export function isValidCategoryImageUrl(src?: string | null): boolean {
  if (!src || typeof src !== "string") return false;
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/")) {
    return trimmed.length > 1 && !trimmed.startsWith("//");
  }
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function getR2PublicHostname(): string | null {
  const configured = process.env.NEXT_PUBLIC_R2_PUBLIC_URL?.trim();
  if (!configured) return null;
  try {
    const parsed = new URL(configured);
    return parsed.protocol === "https:" ? parsed.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

const r2Host = getR2PublicHostname();

const CONFIGURED_NEXT_IMAGE_HOSTS = [
  "res.cloudinary.com",
  ...(r2Host ? [r2Host] : []),
  "images.unsplash.com",
  "encrypted-tbn0.gstatic.com",
  "virasatclub.com",
  "samratfashion.netlify.app",
  "samrat-fashion.vercel.app",
];

const CONFIGURED_NEXT_IMAGE_SUFFIXES = [
  ".googleusercontent.com",
  ".virasatclub.com",
  ".netlify.app",
  ".vercel.app",
];

/**
 * Returns true if the URL matches Next.js `images.remotePatterns` or is a local path,
 * so unconfigured local/ad-hoc URLs can opt into `unoptimized` without throwing a runtime error.
 */
export function isConfiguredNextImageSrc(src?: string | null): boolean {
  if (!src || typeof src !== "string") return false;
  const trimmed = src.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  try {
    const { protocol, hostname } = new URL(trimmed);
    if (protocol !== "https:") return false;
    const host = hostname.toLowerCase();
    if (CONFIGURED_NEXT_IMAGE_HOSTS.includes(host)) return true;
    return CONFIGURED_NEXT_IMAGE_SUFFIXES.some((suffix) => host.endsWith(suffix));
  } catch {
    return false;
  }
}
