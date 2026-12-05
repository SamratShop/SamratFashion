"use client";

import Image from "next/image";
import Link from "next/link";
import dynamic from "next/dynamic";
import { Star, Heart, Share2, Loader2, X } from "lucide-react";
import { useAuthStore } from "@/store/useAuthStore";
import { useWishlistStore, isItemInWishlist } from "@/store/useWishlistStore";
import { useState, useEffect } from "react";
import { optimizeCloudinaryUrl } from "@/lib/imageUtils";
import { toast } from "sonner";

const ProductShareModal = dynamic(
  () => import("@/components/catalog/ProductShareModal").then((m) => m.ProductShareModal),
  { ssr: false }
);

export interface ProductCardProps {
  _id: string;
  productId?: string;
  cardKey?: string;
  slug: string;
  name: string;
  images: string[];
  basePrice: number;
  mrp?: number;
  discount?: number;
  averageRating?: number;
  reviewCount?: number;
  isNewArrival?: boolean;
  isBestSeller?: boolean;
  freeDelivery?: boolean;
  tags?: string[];
  variants?: Array<{
    color: string;
    hexCode?: string;
    images?: string[];
    additionalPrice?: number;
    stock?: number;
    isAvailable?: boolean;
  }>;
  selectedColor?: string;
  selectedColorHex?: string;
  autoRotateVariants?: boolean;
  variantId?: string | null;
  priority?: boolean;
  fetchPriority?: "high" | "low" | "auto";
  belowFold?: boolean;
}

export function ProductCard({
  _id,
  productId,
  cardKey: _cardKey,
  slug,
  name,
  images,
  basePrice,
  mrp,
  discount,
  averageRating = 0,
  reviewCount = 0,
  isNewArrival,
  isBestSeller,
  freeDelivery,
  tags,
  variants,
  selectedColor,
  selectedColorHex,
  autoRotateVariants = false,
  variantId,
  priority = false,
  fetchPriority,
  belowFold = false,
}: ProductCardProps) {
  const actualProductId = productId || (/^[0-9a-fA-F]{24}-/.test(_id) ? _id.slice(0, 24) : _id);
  const variantImages = (variants || []).flatMap((v) => (Array.isArray(v?.images) ? v.images : [])).filter(Boolean);

  // Build one slide per unique color using each variant's first image
  const colorSlides = (() => {
    if (!autoRotateVariants || selectedColor || !variants || variants.length === 0) return [];
    const seen = new Set<string>();
    const slides: Array<{ color: string; hexCode?: string; image: string }> = [];
    for (const v of variants) {
      const c = (v.color || "").trim();
      const firstImg = Array.isArray(v.images) ? v.images.find(Boolean) : undefined;
      if (!c || !firstImg) continue;
      const key = c.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      slides.push({ color: c, hexCode: v.hexCode, image: optimizeCloudinaryUrl(firstImg, 600) });
    }
    return slides;
  })();

  const [activeSlideIdx, setActiveSlideIdx] = useState(0);
  const [isCardHovered, setIsCardHovered] = useState(false);

  useEffect(() => {
    if (colorSlides.length <= 1 || isCardHovered) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    const interval = setInterval(() => {
      setActiveSlideIdx((prev) => (prev + 1) % colorSlides.length);
    }, 3000);
    return () => clearInterval(interval);
  }, [colorSlides.length, isCardHovered]);

  const activeSlide = colorSlides.length > 0 ? colorSlides[activeSlideIdx % colorSlides.length] : undefined;
  const effectiveSelectedColor = selectedColor || activeSlide?.color;
  const effectiveSelectedColorHex = selectedColorHex || activeSlide?.hexCode;

  const rawPrimaryImage =
    images && images.length > 0
      ? images[0]
      : variantImages.length > 0
      ? variantImages[0]
      : "https://images.unsplash.com/photo-1523381210434-271e8be1f52b?q=80&w=2070&auto=format&fit=crop";
  const primaryImage = optimizeCloudinaryUrl(rawPrimaryImage, 600);
  const secondaryImage = optimizeCloudinaryUrl(images[1] || variantImages[1] || rawPrimaryImage, 600);

  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const authLoading = useAuthStore((state) => state.isLoading);
  const isGuest = !authLoading && !isAuthenticated;
  const toggleWishlist = useWishlistStore((state) => state.toggleWishlist);
  const isWishlisted = useWishlistStore((state) =>
    isItemInWishlist(state.items, actualProductId, variantId, selectedColor)
  );
  const [isWishlistLoading, setIsWishlistLoading] = useState(false);
  const [showGuestWishlistHint, setShowGuestWishlistHint] = useState(false);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [shareUrl, setShareUrl] = useState("");

  // Colour swatches / CTA on a card are navigations to the PDP. Remember which one
  // was tapped so the card can acknowledge the tap while the route resolves.
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingHref) return;
    const timer = setTimeout(() => setPendingHref(null), 8000);
    return () => clearTimeout(timer);
  }, [pendingHref]);

  const handleWishlistToggle = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isAuthenticated) {
      setShowGuestWishlistHint((prev) => !prev);
      return;
    }
    setIsWishlistLoading(true);
    try {
      await toggleWishlist(actualProductId, variantId, selectedColor);
    } catch (error: unknown) {
      console.error("Failed to toggle wishlist", error);
      const errMsg =
        (error as { response?: { data?: { message?: string } }; message?: string })?.response?.data?.message ||
        (error instanceof Error ? error.message : "") ||
        "Failed to update wishlist. Please try again.";
      toast.error(errMsg);
    } finally {
      setIsWishlistLoading(false);
    }
  };

  // Extract unique colors and hex codes for swatches
  const uniqueColorData = Array.from(
    new Map(
      variants?.map((v) => [v.color, v.hexCode || "#e5e5e5"]) || []
    )
  ).slice(0, autoRotateVariants ? 5 : 3);

  const targetUrl = effectiveSelectedColor ? `/shop/${slug}?color=${encodeURIComponent(effectiveSelectedColor)}` : `/shop/${slug}`;

  // Mark the tapped control as navigating (Next keeps the actual Link navigation,
  // so prefetching and modifier-click "open in new tab" still behave normally).
  const markNavigating = (href: string) => setPendingHref(href);

  const handleOpenShare = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (typeof window === "undefined") return;
    setShareUrl(`${window.location.origin}${targetUrl}`);
    setIsShareOpen(true);
  };

  return (
    <div
      aria-busy={Boolean(pendingHref)}
      onMouseEnter={() => setIsCardHovered(true)}
      onMouseLeave={() => setIsCardHovered(false)}
      style={belowFold ? { contentVisibility: "auto", containIntrinsicSize: "auto 420px" } : undefined}
      className="group relative flex flex-col justify-between h-full bg-surface-container-lowest rounded-lg overflow-hidden border border-outline-variant/40 streetwear-card transition-[transform,box-shadow] duration-300 hover:-translate-y-1 hover:shadow-lg"
    >
      {/* Image Container with Streetwear Aspect Ratio */}
      <div className="relative aspect-[3/4] bg-neutral-900 overflow-hidden">
        <Link href={targetUrl} prefetch={false} onClick={() => markNavigating(targetUrl)} aria-label={`View details for ${name}`} className="block w-full h-full relative">
          {colorSlides.length > 1 ? (
            <div
              className="flex w-full h-full transition-transform duration-500 ease-out"
              style={{ transform: `translateX(-${(activeSlideIdx % colorSlides.length) * 100}%)` }}
            >
              {colorSlides.map((slide, sIdx) => (
                <div key={slide.color} className="relative w-full h-full shrink-0">
                  <Image
                    src={slide.image}
                    alt={`${name} in ${slide.color}`}
                    fill
                    priority={priority && sIdx === 0}
                    loading={priority && sIdx === 0 ? "eager" : "lazy"}
                    fetchPriority={sIdx === 0 ? fetchPriority || (priority ? "high" : "auto") : "low"}
                    sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
                    className="object-cover"
                  />
                </div>
              ))}
            </div>
          ) : (
            <>
              <Image
                src={activeSlide?.image || primaryImage}
                alt={name}
                fill
                priority={priority}
                loading={priority ? "eager" : "lazy"}
                fetchPriority={fetchPriority || (priority ? "high" : "auto")}
                sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
                className="product-img-primary absolute inset-0 w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-105"
              />
              {secondaryImage && secondaryImage !== primaryImage && (
                <Image
                  src={secondaryImage}
                  alt={`${name} detail view`}
                  fill
                  loading="lazy"
                  sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
                  className="product-img-secondary hidden md:block absolute inset-0 w-full h-full object-cover transition-opacity duration-700 ease-out opacity-0 group-hover:opacity-100"
                />
              )}
            </>
          )}
        </Link>

        {/* Badges */}
        <div className="absolute top-2.5 left-2.5 flex flex-col gap-1.5 z-10 pointer-events-none">
          {isNewArrival && (
            <span className="bg-neutral-950 text-white font-mono text-[9px] uppercase tracking-wider px-2 py-0.5 rounded-xs font-bold border border-neutral-700">
              NEW DROP
            </span>
          )}
          {isBestSeller && !isNewArrival && (
            <span className="bg-primary text-white font-mono text-[9px] uppercase tracking-wider px-2 py-0.5 rounded-xs font-bold">
              BESTSELLER
            </span>
          )}
          {freeDelivery && (
            <span className="bg-emerald-600 text-white font-mono text-[9px] uppercase tracking-wider px-2 py-0.5 rounded-xs font-bold">
              FREE DELIVERY
            </span>
          )}
        </div>

        {/* Quick Actions — wishlist with share directly below */}
        <div className="absolute top-2.5 right-2.5 z-10 flex flex-col items-end gap-2">
          <div className="relative group/wish flex items-center">
            {isGuest && (
              <span className="pointer-events-none mr-1.5 hidden sm:inline-block whitespace-nowrap rounded bg-neutral-950/90 px-2 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-white opacity-0 shadow-sm transition-opacity duration-150 group-hover/wish:opacity-100">
                Sign in to save
              </span>
            )}
            <button
              type="button"
              title={isGuest ? "Sign in to save to wishlist" : isWishlisted ? "Remove from wishlist" : "Add to wishlist"}
              aria-label={isGuest ? "Sign in to save to wishlist" : isWishlisted ? "Remove from wishlist" : "Add to wishlist"}
              disabled={isWishlistLoading}
              onClick={handleWishlistToggle}
              className="w-9 h-9 sm:w-8 sm:h-8 flex items-center justify-center bg-surface/90 backdrop-blur-md rounded-full text-on-surface shadow-sm border border-outline-variant/40 disabled:opacity-50 touch-target-base cursor-pointer transition-transform duration-200 active:scale-90 hover:scale-110"
            >
              <Heart className={`w-4 h-4 transition-colors ${isWishlisted ? "fill-red-600 text-red-600" : "text-neutral-700 hover:text-red-600"}`} />
            </button>
          </div>

          <button
            type="button"
            aria-label="Share this product"
            title="Share this product"
            onClick={handleOpenShare}
            className="w-9 h-9 sm:w-8 sm:h-8 flex items-center justify-center bg-surface/90 backdrop-blur-md rounded-full text-on-surface shadow-sm border border-outline-variant/40 touch-target-base cursor-pointer transition-transform duration-200 active:scale-90 hover:scale-110"
          >
            <Share2 className="w-4 h-4 text-neutral-700" />
          </button>
        </div>

        {/* Inline guest wishlist prompt (prevents silent bounce to /login) */}
        {showGuestWishlistHint && isGuest && (
          <div
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            className="absolute inset-x-2 bottom-2 z-20 flex items-center justify-between gap-2 rounded-md bg-neutral-950/95 px-2.5 py-2 text-white shadow-lg backdrop-blur-md"
          >
            <div className="min-w-0 flex-1">
              <p className="font-mono text-[10px] font-bold uppercase tracking-wider leading-tight">
                Sign in to save
              </p>
              <Link
                href={`/login?redirect=${encodeURIComponent(targetUrl)}&reason=wishlist`}
                prefetch={false}
                className="inline-block font-mono text-[10px] text-primary underline underline-offset-2 font-bold mt-0.5 hover:text-white"
              >
                Sign in &rarr;
              </Link>
            </div>
            <button
              type="button"
              onClick={() => setShowGuestWishlistHint(false)}
              aria-label="Dismiss wishlist sign-in prompt"
              className="p-1 text-neutral-400 hover:text-white shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Product Details */}
      <div className="flex flex-col flex-grow p-3 sm:p-4 space-y-1.5 sm:space-y-2">
        <div className="space-y-0.5 sm:space-y-1">
          <div className="flex justify-between items-start gap-1.5">
            <Link href={targetUrl} prefetch={false} onClick={() => markNavigating(targetUrl)} className="flex-1 min-w-0">
              <h3 className="font-headline-sm text-xs sm:text-sm md:text-base font-bold text-on-surface line-clamp-2 group-hover:text-primary transition-colors tracking-tight leading-snug">
                {name}
              </h3>
            </Link>
            {/* Rating rendered strictly when genuine review data exists */}
            {reviewCount !== undefined && reviewCount > 0 && averageRating !== undefined && averageRating > 0 && (
              <div className="flex items-center gap-0.5 text-neutral-600 shrink-0 font-mono text-[11px] pt-0.5">
                <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
                <span>{averageRating.toFixed(1)}</span>
              </div>
            )}
          </div>

          {/* Garment Tag or Color Spec */}
          {(effectiveSelectedColor || (tags && tags.length > 0)) && (
            <div className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider line-clamp-1">
              {effectiveSelectedColor ? (
                <>
                  <span
                    className="w-2.5 h-2.5 rounded-full border border-black/20 shrink-0 inline-block"
                    style={{
                      backgroundColor:
                        effectiveSelectedColorHex ||
                        variants?.find((v) => v.color?.toLowerCase() === effectiveSelectedColor.toLowerCase())?.hexCode ||
                        "#18181B",
                    }}
                  />
                  <span className="font-bold text-on-surface truncate">{effectiveSelectedColor}</span>
                  {tags && tags.length > 0 && (
                    <>
                      <span className="text-neutral-400">·</span>
                      <span className="text-on-surface-variant truncate">{tags[0]}</span>
                    </>
                  )}
                </>
              ) : tags && tags.length > 0 ? (
                <span className="text-on-surface-variant">{tags.slice(0, 2).join(" · ")}</span>
              ) : null}
            </div>
          )}
        </div>

        {/* Price Row */}
        {(() => {
          const isAvail = (v?: { isAvailable?: boolean; stock?: number }) =>
            Boolean(v) && v?.isAvailable !== false && (v?.stock === undefined || v.stock > 0);
          const colorMatches = effectiveSelectedColor
            ? (variants || []).filter((v) => v.color?.toLowerCase() === effectiveSelectedColor.toLowerCase())
            : variants || [];
          const defaultVariant =
            colorMatches.find((v) => isAvail(v)) ||
            colorMatches[0] ||
            (variants || []).find((v) => isAvail(v)) ||
            variants?.[0];
          const additionalPrice =
            typeof defaultVariant?.additionalPrice === "number" && Number.isFinite(defaultVariant.additionalPrice)
              ? defaultVariant.additionalPrice
              : 0;
          const displayPrice = Math.round(basePrice + additionalPrice);
          const displayMrp = mrp ? Math.round(mrp) : undefined;
          const discountPct =
            displayMrp && displayMrp > displayPrice
              ? Math.round(((displayMrp - displayPrice) / displayMrp) * 100)
              : discount || 0;
          return (
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pt-0.5 sm:pt-1 font-mono">
              <span className="font-bold text-on-surface text-sm sm:text-base md:text-lg">₹{displayPrice.toLocaleString('en-IN')}</span>
              {displayMrp && displayMrp > displayPrice && (
                <>
                  <span className="text-on-surface-variant text-[11px] sm:text-xs line-through">₹{displayMrp.toLocaleString('en-IN')}</span>
                  {discountPct > 0 && (
                    <span className="text-emerald-700 text-[10px] sm:text-xs font-bold font-mono">
                      {discountPct}% OFF
                    </span>
                  )}
                </>
              )}
            </div>
          );
        })()}
        {/* Color Swatches */}
        {uniqueColorData.length > 1 && (
          <div className="flex items-center gap-1.5 pt-1" role="group" aria-label="Available colours">
            {uniqueColorData.map(([color, hex], idx) => {
              const isCurrent = effectiveSelectedColor?.toLowerCase() === color?.toLowerCase();
              const slideIndex = colorSlides.findIndex((s) => s.color.toLowerCase() === color?.toLowerCase());
              const swatchHref = `/shop/${slug}?color=${encodeURIComponent(color)}`;
              return (
                <Link
                  key={idx}
                  href={swatchHref}
                  prefetch={false}
                  onMouseEnter={() => {
                    if (slideIndex >= 0) setActiveSlideIdx(slideIndex);
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    // Already showing this colourway – nothing to navigate to.
                    if (isCurrent) {
                      e.preventDefault();
                      return;
                    }
                    markNavigating(swatchHref);
                  }}
                  title={color}
                  aria-label={`Color: ${color}${isCurrent ? " (selected)" : ""}`}
                  aria-busy={pendingHref === swatchHref}
                  className="relative min-w-[44px] min-h-[44px] -m-2 p-2 flex items-center justify-center cursor-pointer group/swatch"
                >
                  <span
                    className={`block w-3.5 h-3.5 rounded-full border transition-transform group-hover/swatch:scale-125 ${
                      pendingHref === swatchHref ? "animate-pulse ring-2 ring-primary ring-offset-1" : ""
                    } ${
                      isCurrent
                        ? "ring-2 ring-primary ring-offset-1 scale-115 border-white shadow-xs"
                        : "border-neutral-300 ring-1 ring-black/10 opacity-70 group-hover/swatch:opacity-100"
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                  <span className="sr-only">{color}</span>
                </Link>
              );
            })}
          </div>
        )}

        {/* CTA Button */}
        <div className="pt-2 mt-auto">
          <Link
            href={targetUrl}
            prefetch={false}
            onClick={() => markNavigating(targetUrl)}
            className="w-full flex items-center justify-center gap-1.5 py-2 sm:py-2.5 px-2 sm:px-3 border border-outline-variant text-on-surface font-mono text-[10px] sm:text-[11px] uppercase tracking-wider font-bold rounded-md hover:bg-neutral-900 hover:text-white hover:border-neutral-900 active:scale-[0.97] transition-[background-color,border-color,color,transform] duration-150 ease-out min-h-[38px]"
          >
            {pendingHref === targetUrl ? (
              <>
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>OPENING…</span>
              </>
            ) : (
              <span>VIEW PRODUCT →</span>
            )}
          </Link>
        </div>
      </div>

      {/* Navigation veil – delayed slightly so prefetched/fast routes don't flash */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-surface-container-lowest/70 backdrop-blur-[2px] transition-opacity duration-150 ${
          pendingHref ? "opacity-100 delay-150" : "opacity-0"
        }`}
      >
        <span className="flex items-center gap-2 rounded-full bg-neutral-950/90 px-3 py-1.5 font-mono text-[10px] font-bold uppercase tracking-wider text-white shadow-lg">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Loading
        </span>
      </div>
      {isShareOpen && (
        <ProductShareModal
          isOpen={isShareOpen}
          onClose={() => setIsShareOpen(false)}
          productName={name}
          productUrl={shareUrl}
          price={basePrice}
          image={primaryImage}
        />
      )}
    </div>
  );
}
