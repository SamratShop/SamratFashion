/**
 * Translates a stored Cloudinary URL (under samrat-fashion/*) to the configured
 * Cloudflare R2 public URL, stripping any Cloudinary transformation and version segments.
 * Returns non-Cloudinary URLs (Unsplash, local, R2) or unparseable URLs unchanged.
 */
export function translateCloudinaryUrlToR2(
  url?: string,
  r2PublicUrlOverride?: string
): string {
  if (!url || typeof url !== "string") return url || "";
  const trimmed = url.trim();
  if (!trimmed) return "";

  const r2PublicUrl = (r2PublicUrlOverride ?? process.env.NEXT_PUBLIC_R2_PUBLIC_URL ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (!r2PublicUrl) {
    return trimmed;
  }

  if (trimmed.startsWith(`${r2PublicUrl}/`)) {
    return trimmed;
  }

  if (!trimmed.includes("res.cloudinary.com")) {
    return trimmed;
  }

  const match = trimmed.match(
    /^https?:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/(?:(?:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+|[a-zA-Z]_[^/]+),?\/)*(?:v\d+\/)?(samrat-fashion\/.+)$/i
  );
  if (!match || !match[1]) {
    return trimmed;
  }

  return `${r2PublicUrl}/${match[1].replace(/^\/+/, "")}`;
}

/**
 * Injects automatic format, quality, and width capping into raw Cloudinary and Unsplash image URLs.
 * When NEXT_PUBLIC_R2_PUBLIC_URL is configured, Cloudinary URLs are translated to R2 and returned
 * without Cloudinary transformation parameters (Next/Image handles delivery sizing).
 */
export function optimizeCloudinaryUrl(url?: string, width = 600): string {
  if (!url || typeof url !== "string") return url || "";

  // Unwrap double-wrapped Next.js optimized URLs (e.g. copy-pasted production URLs)
  if (url.includes("/_next/image") && url.includes("url=")) {
    try {
      const parsed = new URL(url, "https://virasatclub.com");
      const inner = parsed.searchParams.get("url");
      if (inner) {
        url = inner;
      }
    } catch {
      // ignore
    }
  }

  // Translate Cloudinary -> R2 when R2 public URL is configured, and return R2 URLs unchanged
  const translated = translateCloudinaryUrlToR2(url);
  const r2PublicUrl = (process.env.NEXT_PUBLIC_R2_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  if (r2PublicUrl && translated.startsWith(`${r2PublicUrl}/`)) {
    return translated;
  }

  // Cloudinary optimization
  if (url.includes("res.cloudinary.com") && url.includes("/image/upload/")) {
    if (
      url.includes("/image/upload/f_auto") ||
      url.includes("/image/upload/c_") ||
      url.includes("/image/upload/w_") ||
      url.includes("/image/upload/q_")
    ) {
      return url;
    }
    return url.replace(
      "/image/upload/",
      `/image/upload/f_auto,q_auto:good,w_${width},c_limit/`
    );
  }

  // Unsplash optimization: cap huge master photos (e.g. w=2070) down to card dimensions
  if (url.includes("images.unsplash.com")) {
    try {
      const u = new URL(url);
      u.searchParams.set("w", String(width));
      u.searchParams.set("auto", "format");
      u.searchParams.set("fit", "crop");
      u.searchParams.set("q", "75");
      return u.toString();
    } catch {
      return url;
    }
  }

  return url;
}

export const optimizeImageUrl = optimizeCloudinaryUrl;

/**
 * Compresses and downscales an image file on the client before upload to save storage and bandwidth.
 * Falls back to the original file if canvas compression fails or produces a larger result.
 */
export async function compressImageFile(
  file: File,
  options?: { maxDimension?: number; quality?: number }
): Promise<File> {
  if (typeof window === "undefined" || !file.type.startsWith("image/")) {
    return file;
  }

  const maxDimension = options?.maxDimension ?? 1200;
  const quality = options?.quality ?? 0.78;

  let width = 0;
  let height = 0;
  let source: ImageBitmap | HTMLImageElement | null = null;
  let objectUrl: string | null = null;

  try {
    if (typeof createImageBitmap === "function") {
      const bitmap = await createImageBitmap(file);
      width = bitmap.width;
      height = bitmap.height;
      source = bitmap;
    } else {
      objectUrl = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = objectUrl!;
      });
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
      source = img;
    }

    if (!width || !height) return file;

    const scale = Math.min(1, maxDimension / Math.max(width, height));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;

    ctx.drawImage(source, 0, 0, targetWidth, targetHeight);

    const encode = (mimeType: string) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mimeType, quality));

    let blob = await encode("image/webp");
    if (!blob || blob.type !== "image/webp") {
      blob = await encode("image/jpeg");
    }
    if (!blob || blob.size >= file.size) {
      return file;
    }

    const ext = blob.type === "image/webp" ? "webp" : "jpg";
    const baseName = file.name.replace(/\.[^.]+$/, "") || "photo";
    return new File([blob], `${baseName}.${ext}`, {
      type: blob.type,
      lastModified: Date.now(),
    });
  } catch {
    return file;
  } finally {
    if (source && "close" in source && typeof source.close === "function") {
      source.close();
    }
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
