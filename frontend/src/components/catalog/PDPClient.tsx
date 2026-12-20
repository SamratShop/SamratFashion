"use client";

import { useState, useEffect, useMemo, useRef, useCallback, useTransition } from "react";
import Image from "next/image";
import Link from "next/link";
import { Star, Heart, Ruler, ShoppingBag, Loader2, ZoomIn, X, ChevronLeft, ChevronRight, ShieldCheck, Check, Share2, ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import type { ProductCardProps } from "@/components/catalog/ProductCard";
import { useAuthStore } from "@/store/useAuthStore";
import { useCartStore } from "@/store/useCartStore";
import { useWishlistStore, isItemInWishlist } from "@/store/useWishlistStore";
import dynamic from "next/dynamic";
import { toast } from "sonner";
import { stripProductDescriptionTags } from "@/lib/plainText";
import { FlyToTarget, createFlyFlight, type FlyFlightData } from "@/components/catalog/FlyToTarget";
import { MobileBackButton } from "@/components/ui/MobileBackButton";

const ProductReviewsSection = dynamic(
  () => import("@/components/catalog/ProductReviewsSection"),
  { ssr: true }
);
const SizeGuideModal = dynamic(
  () => import("@/components/catalog/SizeGuideModal"),
  { ssr: true }
);
const ProductShareModal = dynamic(
  () => import("@/components/catalog/ProductShareModal").then((m) => m.ProductShareModal),
  { ssr: true }
);
const PDPRecommendations = dynamic(
  () => import("@/components/catalog/PDPRecommendations"),
  { ssr: true }
);
const PDPLightboxModal = dynamic(
  () => import("@/components/catalog/PDPLightboxModal"),
  { ssr: false }
);
import { useStoreSettings } from "@/lib/useStoreSettings";
import {
  formatFreeShippingRule,
  STORE_DELIVERY_ESTIMATE,
  STORE_DISPATCH_PROMISE,
} from "@/lib/storeSettingsDefaults";
import { optimizeCloudinaryUrl } from "@/lib/imageUtils";
import { getProductFaqs, buildProductImageAlt, computeEffectiveSellingPrice } from "@/lib/seo";

/** Capitalize each word of a raw DB color name at render time (e.g. "steel grey" -> "Steel Grey"). */
function formatColorLabel(color: string): string {
  return color
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

interface Variant {
  _id?: string;
  size: string;
  color: string;
  hexCode?: string;
  sku: string;
  stock?: number;
  maxQuantity?: number;
  additionalPrice?: number;
  images?: string[];
  imageAlts?: string[];
  isAvailable?: boolean;
}

interface SizeGuideRow {
  size: string;
  chest?: number;
  length?: number;
  shoulder?: number;
}

interface Product {
  _id: string;
  slug: string;
  name: string;
  description: string;
  basePrice: number;
  mrp?: number;
  discount?: number;
  images: string[];
  variants: Variant[];
  offers?: Array<{ type: string; description: string }>;
  fabric?: string;
  material?: string;
  pattern?: string;
  brand?: string;
  countryOfOrigin?: string;
  imageAlts?: string[];
  specifications?: {
    pocketCount?: string;
    closureType?: string;
    lining?: string;
    occasion?: string;
    modelInfo?: string;
    collarType?: string;
    sleeveType?: string;
  };
  gsm?: number;
  fit?: string;
  gender?: string;
  careInstructions?: string[];
  printTypes?: string[];
  sizeGuideTable?: SizeGuideRow[];
  averageRating: number;
  reviewCount: number;
  freeDelivery?: boolean;
  category?: {
    _id?: string;
    name?: string;
    slug?: string;
  } | string;
  categoryId?: {
    _id?: string;
    name?: string;
    slug?: string;
  };
}

const isVariantAvailable = (v?: Variant | null): boolean => {
  if (!v) return false;
  if (v.isAvailable === false) return false;
  if (typeof v.stock === "number" && v.stock <= 0) return false;
  return true;
};

// Minimum time the tapped color/size tile stays in its "switching" state, so the
// feedback is always perceptible even when the swap resolves instantly (cached image).
const SWITCH_MIN_FEEDBACK_MS = 320;

const COLOR_HEX_MAP: Record<string, string> = {
  black: "#000000",
  white: "#FFFFFF",
  navy: "#000080",
  "navy blue": "#000080",
  red: "#FF0000",
  blue: "#0000FF",
  green: "#008000",
  yellow: "#FFFF00",
  grey: "#808080",
  gray: "#808080",
  beige: "#F5F5DC",
  pink: "#FFC0CB",
  purple: "#800080",
  brown: "#A52A2A",
  orange: "#FFA500",
  maroon: "#800000",
  olive: "#808000",
  charcoal: "#36454F",
};

const getHexForColor = (colorName: string, explicitHex?: string): string => {
  if (explicitHex && /^#[0-9A-F]{6}$/i.test(explicitHex)) {
    return explicitHex;
  }
  const normalized = (colorName || "").toLowerCase().trim();
  return COLOR_HEX_MAP[normalized] || "#e5e5e5";
};

export function PDPClient({
  product,
  initialSelectedColor,
  initialSelectedSize,
  initialRecommendations,
  initialRecommendationTitle,
}: {
  product: Product;
  initialSelectedColor?: string;
  initialSelectedSize?: string;
  initialRecommendations?: ProductCardProps[];
  initialRecommendationTitle?: string;
}) {
  const [selectedImage, setSelectedImage] = useState(0);
  const [quantity, setQuantity] = useState(1);
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);
  const [isBuyNowLoading, setIsBuyNowLoading] = useState(false);
  const [isSizeGuideOpen, setIsSizeGuideOpen] = useState(false);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [shareUrl, setShareUrl] = useState("");
  const [showGuestWishlistPrompt, setShowGuestWishlistPrompt] = useState(false);
  const [recommendations, setRecommendations] = useState<ProductCardProps[]>(initialRecommendations || []);
  const [recommendationTitle, setRecommendationTitle] = useState(initialRecommendationTitle || "Complete The Look");
  const router = useRouter();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const authLoading = useAuthStore((state) => state.isLoading);
  const isGuest = !authLoading && !isAuthenticated;
  const { items: cartItems, addItem, isLoading: isCartLoading } = useCartStore();
  const wishlistItems = useWishlistStore((state) => state.items);
  const toggleWishlist = useWishlistStore((state) => state.toggleWishlist);
  const isWishlistLoading = useWishlistStore((state) => state.isLoading);
  const { freeShippingThreshold, standardShippingFee } = useStoreSettings();

  // Fetch recommendations client-side if not provided
  useEffect(() => {
    if (initialRecommendations && initialRecommendations.length > 0) {
      setRecommendations(initialRecommendations);
      if (initialRecommendationTitle) setRecommendationTitle(initialRecommendationTitle);
      return;
    }
    async function fetchRecs() {
      try {
        const res = await api.get(`/catalog/products/${product.slug}/recommendations`);
        const recs = res.data?.success && res.data?.data ? (res.data.data.recommendations || []) : [];
        if (recs.length > 0) {
          setRecommendations(recs);
          if (res.data.data.pairingTitle) setRecommendationTitle(res.data.data.pairingTitle);
          return;
        }
      } catch (err) {
        console.error("Failed to load recommendations", err);
      }
      // Fallback to active catalog products if recommendations are empty or failed
      try {
        const fallbackRes = await api.get(`/catalog/products?limit=4`);
        const fallbackItems = (fallbackRes.data?.data || []).filter((p: any) => p.slug !== product.slug).slice(0, 4);
        if (fallbackItems.length > 0) {
          setRecommendations(fallbackItems);
          setRecommendationTitle("You Might Also Like");
        }
      } catch {
        // Keep silent if catalog fallback also fails
      }
    }
    fetchRecs();
  }, [product.slug, initialRecommendations, initialRecommendationTitle]);

  // Extract unique sizes and colors with hex codes
  const sizes = useMemo(
    () => Array.from(new Set(product.variants.map((v) => (v.size || "").trim()).filter(Boolean))),
    [product.variants]
  );
  // On the PDP only, filter getProductFaqs() to the 2 non-redundant questions (sizing advice and payment methods).
  // Delivery, returns, and fabric care are already canonically covered in the tabbed Details block above.
  const productFaqs = useMemo(() => {
    const allFaqs = getProductFaqs({
      ...product,
      category: product.category || product.categoryId,
    });
    return allFaqs.filter(
      (f) =>
        f.q.toLowerCase().includes("size") ||
        f.q.toLowerCase().includes("payment")
    );
  }, [product]);
  const colors = useMemo(
    () =>
      Array.from(
        new Map(
          product.variants
            .filter((v) => Boolean(v.color?.trim()))
            .map((v) => [v.color.trim(), getHexForColor(v.color, v.hexCode)])
        ).entries()
      ),
    [product.variants]
  );

  // Initial color & size determination (failsafe to first variant if no stock)
  const initialColor = useMemo(() => {
    if (initialSelectedColor) {
      const decodedColor = decodeURIComponent(initialSelectedColor).toLowerCase();
      const matchedVariant = product.variants.find((v) => v.color?.toLowerCase() === decodedColor);
      if (matchedVariant?.color) return matchedVariant.color;
    }

    const firstAvail = product.variants.find((v) => isVariantAvailable(v));
    if (firstAvail?.color) return firstAvail.color;
    if (product.variants.length > 0 && product.variants[0].color) return product.variants[0].color;
    // colors[0][0] can be `undefined` if all variants have color: undefined.
    // Always return a string to keep selectedColor typed correctly.
    return (colors.length > 0 ? colors[0][0] : "") || "";
  }, [product.variants, colors, initialSelectedColor]);

  const [selectedColor, setSelectedColor] = useState<string>(initialColor);

  const initialSize = useMemo(() => {
    if (initialSelectedSize) {
      const matchedSize = sizes.find(
        (s) => s.trim().toUpperCase() === initialSelectedSize.trim().toUpperCase()
      );
      if (matchedSize) return matchedSize;
    }
    const targetColor = selectedColor || initialColor;
    // Guard: if no color is defined on any variant, skip color-based lookup.
    if (!targetColor) return sizes.length > 0 ? sizes[0] : "";
    const availForColor = product.variants.find((v) => v.color?.toLowerCase() === targetColor.toLowerCase() && isVariantAvailable(v));
    if (availForColor?.size) return availForColor.size;
    const anyForColor = product.variants.find((v) => v.color?.toLowerCase() === targetColor.toLowerCase());
    if (anyForColor?.size) return anyForColor.size;
    return sizes.length > 0 ? sizes[0] : "";
  }, [product.variants, selectedColor, initialColor, sizes, initialSelectedSize]);

  const [selectedSize, setSelectedSize] = useState<string>(initialSize);
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(0);

  // Sync state if product props update or if selectedColor is uninitialized
  useEffect(() => {
    if (initialColor && (!selectedColor || !product.variants.some(v => v.color?.toLowerCase() === selectedColor.toLowerCase()))) {
      setSelectedColor(initialColor);
    }
  }, [initialColor, selectedColor, product.variants]);

  useEffect(() => {
    if (initialSize && (!selectedSize || !product.variants.some(v => v.size === selectedSize))) {
      setSelectedSize(initialSize);
    }
  }, [initialSize, selectedSize, product.variants]);

  // Client-side query param hydration (e.g. ?color=...&size=...) without de-opting PDP from static generation
  useEffect(() => {
    if (typeof window === "undefined") return;
    const searchParams = new URLSearchParams(window.location.search);
    const colorParam = searchParams.get("color");
    if (colorParam) {
      const decoded = decodeURIComponent(colorParam).toLowerCase();
      const matched = product.variants.find((v) => v.color?.toLowerCase() === decoded);
      if (matched?.color) setSelectedColor(matched.color);
    }
    const sizeParam = searchParams.get("size");
    if (sizeParam && sizes.includes(sizeParam)) {
      setSelectedSize(sizeParam);
    }
  }, [product.variants, sizes]);

  // Derive the selected variant based on size and color (case-insensitive color matching)
  const selectedVariant = useMemo(() => {
    if (!selectedSize) return null;
    if (colors.length > 0 && !selectedColor) return null;
    return (
      product.variants.find((v) => {
        const sizeMatch = (v.size || "").trim().toUpperCase() === selectedSize.trim().toUpperCase();
        if (!sizeMatch) return false;
        if (colors.length === 0 || !selectedColor) return true;
        return (v.color || "").trim().toLowerCase() === selectedColor.trim().toLowerCase();
      }) || null
    );
  }, [selectedSize, selectedColor, product.variants, colors.length]);

  const maxOrderQty = useMemo(() => {
    if (!selectedVariant) return null;
    if (typeof selectedVariant.stock === "number") return Math.max(0, selectedVariant.stock);
    if (typeof selectedVariant.maxQuantity === "number") return Math.max(0, selectedVariant.maxQuantity);
    return null;
  }, [selectedVariant]);

  useEffect(() => {
    if (maxOrderQty !== null && maxOrderQty > 0 && quantity > maxOrderQty) {
      setQuantity(maxOrderQty);
    }
  }, [maxOrderQty, quantity]);

  // Derive the wishlist state for the CURRENTLY SELECTED VARIANT from the
  // subscribed `wishlistItems` slice so React hydration uses Zustand's initial
  // server snapshot (`[]`) instead of reading live `get().items`.
  const currentVariantId = selectedVariant
    ? (selectedVariant._id ? selectedVariant._id.toString() : selectedVariant.sku)
    : null;

  const isWishlisted = isItemInWishlist(wishlistItems, product._id, currentVariantId);

  // Determine active Color-Specific Gallery Images with robust multi-tier fallback
  const currentGalleryImages = useMemo(() => {
    const rawImages = (() => {
      if (selectedVariant?.images && selectedVariant.images.length > 0) {
        return selectedVariant.images;
      }
      if (selectedColor) {
        const colorMatch = product.variants.find(
          (v) => v.color?.toLowerCase() === selectedColor.toLowerCase() && v.images && v.images.length > 0
        );
        if (colorMatch?.images && colorMatch.images.length > 0) {
          return colorMatch.images;
        }
      }
      const anyVariantWithImages = product.variants.find((v) => v.images && v.images.length > 0);
      if (anyVariantWithImages?.images && anyVariantWithImages.images.length > 0) {
        return anyVariantWithImages.images;
      }
      if (product.images && product.images.length > 0) {
        return product.images;
      }
      return ["https://images.unsplash.com/photo-1523381210434-271e8be1f52b?q=80&w=2070&auto=format&fit=crop"];
    })();
    return rawImages.map((img) => optimizeCloudinaryUrl(img, 800));
  }, [selectedVariant, selectedColor, product.variants, product.images]);
  const [activeDetailsTab, setActiveDetailsTab] = useState<
    "description" | "specifications" | "delivery" | "care"
  >("description");

  const { descriptionIntro, deduplicatedBullets } = useMemo(() => {
    const raw = stripProductDescriptionTags(product.description || "").trim();
    if (!raw) return { descriptionIntro: "", deduplicatedBullets: [] };

    // Separate intro and key features
    const parts = raw.split(/Key Features:\s*/i);
    const introRaw = parts[0].trim();
    const bulletsSection = parts[1] || "";

    // Intro: max 2 sentences
    const sentences = introRaw
      .replace(/\r\n/g, "\n")
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const descriptionIntro = sentences.slice(0, 2).join(" ");

    // Extract bullets and remove any bullet that only repeats collar / closure / pockets / fit / occasion / care
    const repeatingRegex = /\b(collar|closure|pocket|fit|tailoring|occasion|care)\b/i;
    const bulletLines = (bulletsSection || raw)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("•") || line.startsWith("-") || line.startsWith("*"))
      .map((line) => line.replace(/^[•\-*]\s*/, "").trim())
      .filter((bullet) => !repeatingRegex.test(bullet));

    return { descriptionIntro, deduplicatedBullets: bulletLines };
  }, [product.description]);

  const touchStartX = useRef<number | null>(null);

  // ── Variant switch feedback ────────────────────────────────────────────────
  // Selecting a colorway/size is local state, but the new hero image still has to
  // decode and the URL sync is a router round-trip. Tracking the pending tile lets
  // the tapped control acknowledge the tap with a spinner instead of feeling dead.
  const [pendingSwitch, setPendingSwitch] = useState<{ kind: "color" | "size"; value: string } | null>(null);
  const switchStartedAtRef = useRef(0);
  const [, startBackgroundNav] = useTransition();

  const heroImageSrc = currentGalleryImages[selectedImage] || currentGalleryImages[0] || "";
  const heroImageRef = useRef<HTMLDivElement>(null);
  const [flyFlight, setFlyFlight] = useState<FlyFlightData | null>(null);
  const handleFlyComplete = useCallback((flightId: string) => {
    setFlyFlight((prev) => (prev?.id === flightId ? null : prev));
  }, []);
  const [loadedHeroSrc, setLoadedHeroSrc] = useState<string | null>(null);
  const isHeroImageLoading = Boolean(heroImageSrc) && loadedHeroSrc !== heroImageSrc;

  const beginSwitch = useCallback((kind: "color" | "size", value: string) => {
    switchStartedAtRef.current = Date.now();
    setPendingSwitch({ kind, value });
  }, []);

  // Release the spinner once the new hero image has painted (color) or the
  // minimum feedback window has elapsed (size never swaps the gallery).
  useEffect(() => {
    if (!pendingSwitch) return;
    if (pendingSwitch.kind === "color" && isHeroImageLoading) return;
    const elapsed = Date.now() - switchStartedAtRef.current;
    const remaining = Math.max(0, SWITCH_MIN_FEEDBACK_MS - elapsed);
    const timer = setTimeout(() => setPendingSwitch(null), remaining);
    return () => clearTimeout(timer);
  }, [pendingSwitch, isHeroImageLoading]);

  // Safety valve: never leave a tile spinning if an image stalls on the network.
  useEffect(() => {
    if (!pendingSwitch) return;
    const timer = setTimeout(() => setPendingSwitch(null), 5000);
    return () => clearTimeout(timer);
  }, [pendingSwitch]);

  const touchEndX = useRef<number | null>(null);
  const isSwiping = useRef(false);

  const handleNextImage = useCallback(() => {
    if (currentGalleryImages.length <= 1) return;
    setSelectedImage((prev) => (prev + 1) % currentGalleryImages.length);
  }, [currentGalleryImages.length]);

  const handlePrevImage = useCallback(() => {
    if (currentGalleryImages.length <= 1) return;
    setSelectedImage((prev) => (prev === 0 ? currentGalleryImages.length - 1 : prev - 1));
  }, [currentGalleryImages.length]);

  const onTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.targetTouches[0].clientX;
    touchEndX.current = null;
    isSwiping.current = false;
  };

  const onTouchMove = (e: React.TouchEvent) => {
    touchEndX.current = e.targetTouches[0].clientX;
    if (touchStartX.current !== null && Math.abs(touchStartX.current - e.targetTouches[0].clientX) > 10) {
      isSwiping.current = true;
    }
  };

  const onTouchEnd = () => {
    if (touchStartX.current !== null && touchEndX.current !== null) {
      const diff = touchStartX.current - touchEndX.current;
      const minSwipeDist = 35;
      if (diff > minSwipeDist) {
        handleNextImage();
      } else if (diff < -minSwipeDist) {
        handlePrevImage();
      }
    }
    touchStartX.current = null;
    touchEndX.current = null;
    setTimeout(() => {
      isSwiping.current = false;
    }, 120);
  };


  // Color change handler - switches color and resets main image to index 0 of new color gallery
  const handleColorChange = (newColor: string) => {
    if (newColor.trim().toLowerCase() === (selectedColor || "").trim().toLowerCase()) return;
    beginSwitch("color", newColor);
    setSelectedColor(newColor);
    setSelectedImage(0); // Reset gallery index to 0 for new color
    const validVariantsForColor = product.variants.filter((v) => v.color === newColor && isVariantAvailable(v));
    const isCurrentSizeAvailable = validVariantsForColor.some((v) => v.size === selectedSize);

    let newSize = selectedSize;
    if (!isCurrentSizeAvailable && validVariantsForColor.length > 0) {
      newSize = validVariantsForColor[0].size;
      setSelectedSize(newSize);
    }

    // Update URL to reflect selected color and size so it persists on refresh
    if (typeof window !== "undefined") {
      const newParams = new URLSearchParams(window.location.search);
      newParams.set("color", newColor);
      newParams.set("size", newSize);
      // Keep the URL sync off the urgent path so the tile spinner paints instantly.
      startBackgroundNav(() => {
        router.replace(`?${newParams.toString()}`, { scroll: false });
      });
    }
  };

  const handleSizeChange = (newSize: string) => {
    if (newSize === selectedSize) return;
    beginSwitch("size", newSize);
    setSelectedSize(newSize);
    if (typeof window !== "undefined") {
      const newParams = new URLSearchParams(window.location.search);
      newParams.set("size", newSize);
      startBackgroundNav(() => {
        router.replace(`?${newParams.toString()}`, { scroll: false });
      });
    }
  };

  const isSelectedVariantAvailable = isVariantAvailable(selectedVariant);

  // Dynamic price calculation taking variant additionalPrice and product discount into account
  // Matches backend PricingService.calculateItemPricing
  const currentPrice = useMemo(() => {
    return computeEffectiveSellingPrice(
      product.basePrice || 0,
      selectedVariant?.additionalPrice || 0,
      product.discount || 0
    );
  }, [product.basePrice, product.discount, selectedVariant]);

  const displayMrp = useMemo(() => {
    if (!product.mrp) return undefined;
    return Math.round(product.mrp);
  }, [product.mrp]);

  // Derive if the current selected variant is in the cart
  const isInCart = useMemo(() => {
    if (!selectedVariant) return false;
    return cartItems.some((item) => {
      const pId = typeof item.productId === "object" ? item.productId?._id : item.productId;
      const vId = item.variantId;
      const matchesProd = pId === product._id;
      const matchesVariant =
        vId === selectedVariant._id ||
        vId === selectedVariant.sku ||
        (item.variantDetails?.size === selectedVariant.size && item.variantDetails?.color === selectedColor);
      return matchesProd && matchesVariant;
    });
  }, [cartItems, product._id, selectedVariant, selectedColor]);

  const currentProductPath = useMemo(() => {
    const params = new URLSearchParams();
    if (selectedColor) params.set("color", selectedColor);
    if (selectedSize) params.set("size", selectedSize);
    const qs = params.toString();
    return `/shop/${product.slug}${qs ? `?${qs}` : ""}`;
  }, [product.slug, selectedColor, selectedSize]);

  const handleAddToCart = async (e?: React.MouseEvent<HTMLButtonElement>) => {
    if (!isAuthenticated) {
      router.push(`/login?redirect=${encodeURIComponent(currentProductPath)}&reason=product`);
      return;
    }
    if (isInCart) {
      router.push("/cart");
      return;
    }
    if (!selectedVariant || !isSelectedVariantAvailable) {
      toast.error("Please select an available size and color.");
      return;
    }
    if (selectedVariant.stock !== undefined && selectedVariant.stock < quantity) {
      toast.error("Not enough stock available.");
      return;
    }

    const clickedButton = e?.currentTarget ?? null;

    try {
      const variantIdToUse = selectedVariant._id ? selectedVariant._id.toString() : selectedVariant.sku;
      await addItem(product._id, variantIdToUse, quantity);

      const flight = createFlyFlight({
        target: "cart-bag",
        imageSrc: heroImageSrc,
        sourceImageEl: heroImageRef.current,
        fallbackButtonEl: clickedButton,
        borderRadius: "12px",
      });
      if (flight) setFlyFlight(flight);

      // Analytics event: add_to_cart
      import("@/lib/analytics").then(({ trackAddToCart }) => {
        trackAddToCart({
          id: product._id,
          name: product.name,
          price: product.basePrice,
          quantity,
          variantSize: selectedVariant.size,
          variantColor: selectedColor,
        });
      });
    } catch (error: unknown) {
      console.error(error);
      const errMsg =
        (error as { response?: { data?: { message?: string } }; message?: string })?.response?.data?.message ||
        (error instanceof Error ? error.message : "") ||
        "Failed to add item to bag. Please try again.";
      toast.error(errMsg);
    }
  };

  // Track PDP View Event on Mount
  useEffect(() => {
    if (product) {
      import("@/lib/analytics").then(({ trackProductView }) => {
        trackProductView({
          id: product._id,
          name: product.name,
          price: product.basePrice,
        });
      });
    }
  }, [product]);

  const handleBuyNow = async () => {
    if (!isAuthenticated) {
      router.push(`/login?redirect=${encodeURIComponent(currentProductPath)}&reason=product`);
      return;
    }
    if (!selectedVariant || !isSelectedVariantAvailable) {
      toast.error("Please select an available size and color.");
      return;
    }
    if (selectedVariant.stock !== undefined && selectedVariant.stock < quantity) {
      toast.error("Not enough stock available.");
      return;
    }

    setIsBuyNowLoading(true);
    try {
      const variantIdToUse = selectedVariant._id ? selectedVariant._id.toString() : selectedVariant.sku;
      await addItem(product._id, variantIdToUse, quantity);
      router.push("/cart");
    } catch (error: unknown) {
      console.error(error);
      const errMsg =
        (error as { response?: { data?: { message?: string } }; message?: string })?.response?.data?.message ||
        (error instanceof Error ? error.message : "") ||
        "Failed to start checkout. Please try again.";
      toast.error(errMsg);
    } finally {
      setIsBuyNowLoading(false);
    }
  };

  const handleWishlistToggle = async (e: React.MouseEvent) => {
    e.preventDefault();
    if (!isAuthenticated) {
      setShowGuestWishlistPrompt(true);
      return;
    }
    const wasWishlisted = isWishlisted;
    const clickedButton = e.currentTarget as HTMLElement;
    // Always use the CURRENT variant — currentVariantId updates whenever the user
    // switches color or size, so there is no stale-closure risk here.
    try {
      await toggleWishlist(product._id, currentVariantId);
      if (!wasWishlisted) {
        const flight = createFlyFlight({
          target: "wishlist-heart",
          imageSrc: heroImageSrc,
          sourceImageEl: heroImageRef.current,
          fallbackButtonEl: clickedButton,
          borderRadius: "12px",
        });
        if (flight) setFlyFlight(flight);
      }
    } catch (error: unknown) {
      console.error(error);
      const errMsg =
        (error as { response?: { data?: { message?: string } }; message?: string })?.response?.data?.message ||
        (error instanceof Error ? error.message : "") ||
        "Failed to update wishlist. Please try again.";
      toast.error(errMsg);
    }
  };

  const handleOpenShare = () => {
    const origin =
      typeof window !== "undefined"
        ? window.location.origin
        : process.env.NEXT_PUBLIC_SITE_URL || "";

    // Deep-link the currently selected color/size so the recipient lands on
    // the same variant the sender was looking at.
    const params = new URLSearchParams();
    if (selectedColor) params.set("color", selectedColor);
    if (selectedSize) params.set("size", selectedSize);
    const query = params.toString();

    setShareUrl(`${origin}/shop/${product.slug}${query ? `?${query}` : ""}`);
    setIsShareOpen(true);
  };

  const handleCloseShare = useCallback(() => setIsShareOpen(false), []);

  // Lightbox helpers
  const openLightbox = (idx: number) => {
    setLightboxIndex(idx);
    setIsLightboxOpen(true);
  };
  const closeLightbox = () => setIsLightboxOpen(false);

  return (
    <>
      {/* Lightbox Modal */}
      {isLightboxOpen && (
        <PDPLightboxModal
          onClose={closeLightbox}
          images={currentGalleryImages}
          initialIndex={lightboxIndex}
          productName={product.name}
        />
      )}

      <div className="lg:hidden max-w-container-max mx-auto w-full mb-1">
        <MobileBackButton fallbackHref="/shop" label="Back" />
      </div>

    <div className="flex flex-col lg:flex-row gap-8 lg:gap-10 max-w-container-max mx-auto w-full pb-6 sm:pb-8 lg:pb-10 items-start">

      {/* ─── Image Gallery & Craftsmanship Column ─── */}
      <div className="w-full lg:w-[52%] flex flex-col gap-4 lg:sticky lg:top-24 self-start">
        <div className="flex flex-col-reverse md:flex-row gap-3 md:gap-4">

        {/* ── Thumbnails ── */}
        {/* Desktop: vertical column on left │ Mobile: horizontal row below main image */}
        <div
          className="
            flex md:flex-col gap-2.5
            overflow-x-auto md:overflow-y-auto md:overflow-x-hidden
            hide-scrollbar
            shrink-0
            md:w-[78px]
            md:max-h-[540px]
          "
        >
          {currentGalleryImages.map((img, idx) => (
            <button
              key={`thumb-${idx}`}
              onClick={() => setSelectedImage(idx)}
              aria-label={`View image ${idx + 1}`}
              className={`
                relative shrink-0
                w-[72px] h-[90px] md:w-[78px] md:h-[98px]
                rounded-lg overflow-hidden
                border-2 transition-[border-color,box-shadow] duration-200
                group
                ${
                  selectedImage === idx
                    ? "border-on-surface shadow-sm"
                    : "border-outline-variant/30 hover:border-outline-variant/70"
                }
              `}
            >
              <Image
                src={optimizeCloudinaryUrl(img, 160)}
                alt={
                  selectedVariant?.imageAlts?.[idx] ||
                  product.imageAlts?.[idx] ||
                  buildProductImageAlt({
                    productName: product.name,
                    brand: product.brand,
                    color: selectedColor ? formatColorLabel(selectedColor) : undefined,
                    index: idx,
                  })
                }
                fill
                sizes="78px"
                className="object-cover group-hover:scale-105 transition-transform duration-300"
              />
              {selectedImage === idx && (
                <div className="absolute inset-0 ring-1 ring-inset ring-on-surface/10 rounded-md pointer-events-none" />
              )}
            </button>
          ))}
        </div>

        {/* ── Main Image ── */}
        <div className="relative w-full md:flex-1 group">
          {/* Image container */}
          <div
            onTouchStart={onTouchStart}
            onTouchMove={onTouchMove}
            onTouchEnd={onTouchEnd}
            className="
              relative w-full
              aspect-[4/5]
              bg-surface-container-low
              rounded-xl overflow-hidden
              border border-outline-variant/20
              shadow-sm
              cursor-zoom-in select-none
            "
            onClick={() => {
              if (!isSwiping.current) {
                openLightbox(selectedImage);
              }
            }}
          >
            <div
              ref={heroImageRef}
              key={currentGalleryImages[selectedImage] || selectedImage}
              className="absolute inset-0 transition-opacity duration-150 ease-out"
            >
              <Image
                src={currentGalleryImages[selectedImage] || currentGalleryImages[0]}
                alt={
                  selectedVariant?.imageAlts?.[selectedImage] ||
                  product.imageAlts?.[selectedImage] ||
                  buildProductImageAlt({
                    productName: product.name,
                    brand: product.brand,
                    color: selectedColor ? formatColorLabel(selectedColor) : undefined,
                    index: selectedImage,
                  })
                }
                fill
                className="object-contain transition-transform duration-500 ease-in-out group-hover:scale-[1.03]"
                priority
                loading="eager"
                fetchPriority="high"
                sizes="(max-width: 768px) 100vw, 55vw"
                onLoad={() => setLoadedHeroSrc(heroImageSrc)}
                onError={() => setLoadedHeroSrc(heroImageSrc)}
              />
            </div>

            {/* Loading veil – only fades in if the image takes longer than ~100ms,
                so cached swaps stay flicker-free while slow ones stay explained. */}
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-0 z-[5] flex items-center justify-center bg-surface-container-low/60 backdrop-blur-[2px] transition-opacity duration-150 ${
                isHeroImageLoading ? "opacity-100 delay-100" : "opacity-0 delay-0"
              }`}
            >
              <Loader2 className="w-6 h-6 animate-spin text-on-surface-variant" />
            </div>
            {/* Gradient overlay at bottom – subtle */}
            <div className="absolute bottom-0 left-0 right-0 h-16 bg-gradient-to-t from-black/5 to-transparent pointer-events-none rounded-b-xl" />

            {/* ── Zoom icon ── */}
            <button
              onClick={(e) => { e.stopPropagation(); openLightbox(selectedImage); }}
              className="
                absolute top-3 left-3
                bg-surface-container-lowest/75 backdrop-blur-sm
                rounded-full p-2
                text-on-surface/60 hover:text-on-surface
                opacity-0 group-hover:opacity-100
                transition-[color,opacity] duration-200
                shadow-sm
                z-10
              "
              aria-label="View fullscreen"
            >
              <ZoomIn className="w-4 h-4" />
            </button>

            {/* ── Product quick actions: wishlist, then share directly below ── */}
            <div className="absolute top-3 right-3 z-10 flex flex-col items-end gap-2">
              <div className="relative group/wish flex items-center">
                {isGuest && (
                  <span className="pointer-events-none mr-2 hidden sm:inline-block whitespace-nowrap rounded-md bg-on-surface/90 px-2.5 py-1 font-sans text-xs font-semibold text-white opacity-0 shadow-md transition-opacity duration-150 group-hover/wish:opacity-100">
                    Sign in to save
                  </span>
                )}
                <button
                  disabled={isWishlistLoading}
                  onClick={(e) => { e.stopPropagation(); handleWishlistToggle(e); }}
                  className="
                    bg-surface-container-lowest/80 backdrop-blur-sm
                    p-2.5 rounded-full
                    text-on-surface hover:text-red-500
                    hover:scale-110 active:scale-90
                    transition-[color,transform] duration-200
                    shadow-md
                    disabled:opacity-50
                  "
                  title={isGuest ? "Sign in to save to wishlist" : isWishlisted ? "Remove from wishlist" : "Add to wishlist"}
                  aria-label={isGuest ? "Sign in to save to wishlist" : isWishlisted ? "Remove from wishlist" : "Add to wishlist"}
                >
                  <Heart
                    className={`w-5 h-5 transition-[fill,color,transform] duration-200 ${
                      isWishlisted ? "fill-red-500 text-red-500 scale-110" : ""
                    }`}
                  />
                </button>
              </div>

              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); handleOpenShare(); }}
                className="
                  bg-surface-container-lowest/80 backdrop-blur-sm
                  p-2.5 rounded-full
                  text-on-surface hover:text-primary
                  hover:scale-110 active:scale-90
                  transition-[color,transform] duration-200
                  shadow-md
                "
                aria-label="Share this product"
                title="Share this product"
              >
                <Share2 className="w-5 h-5" />
              </button>
            </div>

            {/* Guest inline wishlist prompt (avoids abrupt redirect on heart click) */}
            {showGuestWishlistPrompt && isGuest && (
              <div
                onClick={(e) => e.stopPropagation()}
                role="status"
                className="absolute bottom-3 left-3 right-3 z-20 flex items-center justify-between gap-2 rounded-lg bg-on-surface/95 px-3.5 py-2.5 text-white shadow-lg backdrop-blur-md"
              >
                <span className="text-xs font-body-sm">
                  Sign in to save this piece to your wishlist.
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <Link
                    href={`/login?redirect=${encodeURIComponent(currentProductPath)}&reason=wishlist`}
                    className="rounded bg-surface px-2.5 py-1 font-sans text-xs font-semibold text-on-surface hover:bg-surface-container transition-colors"
                  >
                    Sign In &rarr;
                  </Link>
                  <button
                    type="button"
                    onClick={() => setShowGuestWishlistPrompt(false)}
                    aria-label="Dismiss sign in notice"
                    className="p-1 text-secondary-fixed-dim hover:text-white transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* ── Mobile & Desktop Prev / Next Navigation Arrows ── */}
            {currentGalleryImages.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handlePrevImage();
                  }}
                  className="
                    absolute left-2.5 top-1/2 -translate-y-1/2
                    w-11 h-11
                    bg-surface-container-lowest/85 backdrop-blur-sm
                    border border-outline-variant/40 rounded-full
                    flex items-center justify-center
                    text-on-surface hover:bg-white
                    shadow-sm transition-[background-color,opacity,transform] duration-150
                    cursor-pointer z-10
                    opacity-80 hover:opacity-100 hover:scale-105 active:scale-95
                  "
                  aria-label="Previous image"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleNextImage();
                  }}
                  className="
                    absolute right-2.5 top-1/2 -translate-y-1/2
                    w-11 h-11
                    bg-surface-container-lowest/85 backdrop-blur-sm
                    border border-outline-variant/40 rounded-full
                    flex items-center justify-center
                    text-on-surface hover:bg-white
                    shadow-sm transition-[background-color,opacity,transform] duration-150
                    cursor-pointer z-10
                    opacity-80 hover:opacity-100 hover:scale-105 active:scale-95
                  "
                  aria-label="Next image"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </>
            )}

            {/* ── Image counter dot indicators ── */}
            {currentGalleryImages.length > 1 && (
              <div className="absolute bottom-2 left-1/2 -translate-x-1/2 flex gap-0.5 md:hidden">
                {currentGalleryImages.map((_, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setSelectedImage(i); }}
                    className="min-w-6 min-h-6 flex items-center justify-center cursor-pointer"
                    aria-label={`Image ${i + 1}`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full transition-[background-color,transform] duration-200 ${
                        i === selectedImage
                          ? "bg-on-surface scale-125"
                          : "bg-on-surface/30 hover:bg-on-surface/60"
                      }`}
                    />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

    </div>

      {/* Product Details Column */}
      <div className="w-full lg:w-[48%] flex flex-col pt-1 lg:pt-4 pr-0 lg:pr-4 space-y-6">
        {/* Title & Ratings */}
        <div className="space-y-2 border-b border-outline-variant/30 pb-5">
          <h1 className="font-headline-lg text-2xl sm:text-3xl lg:text-4xl font-semibold text-on-surface tracking-normal leading-tight">
            {product.name}
          </h1>

          {product.averageRating > 0 && (
            <div className="flex flex-wrap items-center gap-4 text-xs font-sans">
              <button
                type="button"
                onClick={() => document.getElementById("reviews")?.scrollIntoView({ behavior: "smooth" })}
                className="flex items-center gap-1.5 text-on-surface-variant bg-surface-container hover:bg-surface-container-high transition-colors px-2.5 py-1 rounded-sm cursor-pointer"
                aria-label="View customer reviews"
              >
                <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                <span className="font-semibold text-on-surface">{product.averageRating.toFixed(1)}</span>
                <span className="text-on-surface-variant">({product.reviewCount || 0} reviews)</span>
              </button>
            </div>
          )}
        </div>

        {/* Price Row */}
        <div className="flex items-baseline gap-3.5 pt-1">
          <span className="font-price-lg text-3xl sm:text-4xl font-bold text-on-surface tracking-tight tabular-nums">
            ₹{currentPrice.toLocaleString('en-IN')}
          </span>
          {displayMrp && displayMrp > currentPrice && (
            <div className="flex items-center gap-2.5 font-sans">
              <span className="text-on-surface-variant line-through text-base tabular-nums">₹{displayMrp.toLocaleString('en-IN')}</span>
              <span className="text-on-surface text-xs font-semibold">
                {product.discount ? `Save ${product.discount}%` : `Save ${Math.round(((displayMrp - currentPrice) / displayMrp) * 100)}%`}
              </span>
            </div>
          )}
          <span className="font-sans text-on-surface text-xs ml-auto">(Incl. taxes)</span>
        </div>

        {/* Color Selection - Dedicated Visual Tiles */}
        {colors.length > 0 && (
          <div className="space-y-3 pt-2">
            <div className="flex items-center text-xs font-sans">
              <span className="font-semibold uppercase tracking-wider text-on-surface flex items-center gap-1.5">
                Color: <span className="text-primary font-semibold normal-case tracking-normal">{formatColorLabel(selectedColor)}</span>
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {colors.map(([color, hex], idx) => {
                const isSelected = selectedColor?.trim().toLowerCase() === color.trim().toLowerCase();
                const isSwitching =
                  pendingSwitch?.kind === "color" &&
                  pendingSwitch.value.trim().toLowerCase() === color.trim().toLowerCase();
                // Find first image for this colorway across variants
                const colorVariant = product.variants.find(
                  (v) => (v.color || "").trim().toLowerCase() === color.trim().toLowerCase() && v.images && v.images.length > 0
                );
                const colorThumbnail = colorVariant?.images?.[0] || product.images?.[0];
                const displayColor = formatColorLabel(color);

                return (
                  <button
                    key={`color-tile-${color || idx}`}
                    type="button"
                    onClick={() => handleColorChange(color)}
                    aria-busy={isSwitching}
                    aria-label={`${displayColor}, ${isSwitching ? "switching" : isSelected ? "selected" : "available"}`}
                    className={`group/tile relative flex items-center gap-2.5 p-2 rounded-lg border text-left transition-[border-color,background-color,box-shadow,transform] cursor-pointer ${
                      isSelected
                        ? "border-brand bg-surface-container-high ring-2 ring-brand ring-offset-1 shadow-xs scale-[1.01]"
                        : "border-outline-variant/60 bg-surface-container-lowest hover:border-on-surface hover:bg-surface-container-low"
                    } ${isSwitching ? "cursor-progress" : ""}`}
                  >
                    {/* Thumbnail or Swatch preview */}
                    <div className="relative w-12 h-14 rounded-md overflow-hidden bg-secondary shrink-0 border border-black/10">
                      {colorThumbnail ? (
                        <Image
                          src={optimizeCloudinaryUrl(colorThumbnail, 120)}
                          alt={`${product.name} in ${displayColor}`}
                          fill
                          sizes="48px"
                          className="object-cover transition-transform group-hover/tile:scale-105"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center" style={{ backgroundColor: hex }} />
                      )}
                      {/* Floating mini-swatch dot on thumbnail */}
                      <span
                        className="absolute bottom-1 right-1 w-3.5 h-3.5 rounded-full border border-white shadow-xs"
                        style={{ backgroundColor: hex }}
                        title={displayColor}
                      />
                    </div>

                    {/* Color Details */}
                    <div className="flex-1 min-w-0 pr-1">
                      <p className="text-xs font-semibold leading-snug break-words text-on-surface">
                        {displayColor}
                      </p>
                      {isSwitching ? (
                        <p className="text-xs font-sans mt-0.5 text-primary flex items-center gap-1">
                          Switching…
                        </p>
                      ) : isSelected ? (
                        <p className="text-xs font-sans mt-0.5 text-brand font-semibold flex items-center gap-1">
                          <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                          <span>Selected</span>
                        </p>
                      ) : null}
                    </div>

                    {/* Per-tile pending spinner */}
                    {isSwitching && (
                      <span className="absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-white/75 backdrop-blur-[1px]">
                        <Loader2 className="w-4 h-4 animate-spin text-on-surface" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Size Selection */}
        <div className="space-y-2.5 pt-2">
          <div className="flex justify-between items-center text-xs font-sans">
            <span className="font-semibold uppercase tracking-wider text-on-surface">
              Select Size:{" "}<span className="text-primary">{selectedSize}</span>
            </span>
            <button
              type="button"
              onClick={() => setIsSizeGuideOpen(true)}
              className="text-on-surface hover:text-on-surface-variant font-sans text-xs flex items-center gap-1 hover:underline cursor-pointer uppercase font-semibold"
            >
              <Ruler className="w-3.5 h-3.5" /> Size Guide
            </button>
          </div>

          <div className="grid grid-cols-5 sm:grid-cols-6 gap-2">
            {sizes.map((size, idx) => {
              const isSelected = selectedSize.trim().toUpperCase() === size.trim().toUpperCase();
              const isSwitching = pendingSwitch?.kind === "size" && pendingSwitch.value === size;
              const variantForSize = product.variants.find(
                (v) =>
                  (v.size || "").trim().toUpperCase() === size.trim().toUpperCase() &&
                  (!selectedColor || (v.color || "").trim().toLowerCase() === selectedColor.trim().toLowerCase())
              );
              const isAvailable = isVariantAvailable(variantForSize);

              return (
                <button
                  key={`size-${size || idx}`}
                  type="button"
                  disabled={!isAvailable}
                  aria-busy={isSwitching}
                  onClick={() => handleSizeChange(size)}
                  className={`py-2.5 rounded-md border font-sans text-xs transition-colors uppercase min-h-[48px] flex items-center justify-center ${
                    isSelected
                      ? "border-on-surface bg-on-surface text-white font-semibold shadow-xs"
                      : !isAvailable
                        ? "border-outline-variant bg-surface-container-low text-on-surface-variant line-through cursor-not-allowed"
                        : "border-outline-variant/60 hover:border-on-surface text-on-surface bg-surface-container-lowest"
                  } ${isSwitching ? "disabled:cursor-progress" : ""}`}
                >
                  {isSwitching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : size}
                </button>
              );
            })}
          </div>
          {selectedVariant && isVariantAvailable(selectedVariant) && ((selectedVariant as Variant & { isLowStock?: boolean }).isLowStock || (selectedVariant.stock !== undefined && selectedVariant.stock > 0 && selectedVariant.stock < 10)) && (
            <p className="text-amber-700 font-sans text-xs font-semibold">
              ONLY A FEW LEFT IN STOCK
            </p>
          )}
          {selectedVariant && !isSelectedVariantAvailable && (
            <p className="text-red-700 font-sans text-xs font-semibold">
              CURRENTLY UNAVAILABLE FOR PURCHASE
            </p>
          )}
        </div>

        {/* Action Buttons */}
        <div className="space-y-3 pt-2">
          {/* Row 1: Quantity + Add to Cart / View Bag */}
          <div className="flex items-center gap-3">
            {/* Quantity Selector */}
            <div className="flex items-center justify-between border-2 border-outline-variant/60 rounded-lg h-12 w-28 sm:w-32 bg-surface-container-lowest font-sans px-1 shrink-0">
              <button
                type="button"
                disabled={quantity <= 1}
                onClick={() => setQuantity(Math.max(1, quantity - 1))}
                className="w-9 h-full flex items-center justify-center text-on-surface-variant hover:text-on-surface disabled:opacity-35 disabled:cursor-not-allowed transition-colors text-base"
                aria-label="Decrease quantity"
              >-</button>
              <span className="font-bold text-on-surface text-sm tabular-nums">{quantity}</span>
              <button
                type="button"
                disabled={!selectedVariant || !isSelectedVariantAvailable || (maxOrderQty !== null && quantity >= maxOrderQty)}
                onClick={() =>
                  setQuantity(
                    maxOrderQty !== null ? Math.min(maxOrderQty, quantity + 1) : quantity + 1
                  )
                }
                className="w-9 h-full flex items-center justify-center text-on-surface-variant hover:text-on-surface disabled:opacity-35 disabled:cursor-not-allowed transition-colors text-base"
                aria-label="Increase quantity"
              >+</button>
            </div>

            {/* Add to Cart / View Bag Button */}
            {isInCart ? (
              <button
                type="button"
                onClick={() => router.push("/cart")}
                className="flex-1 h-12 font-sans uppercase tracking-wider font-bold text-xs rounded-lg transition-colors flex items-center justify-center gap-2 border-2 border-emerald-600 bg-emerald-50 text-emerald-950 hover:bg-emerald-100 shadow-xs cursor-pointer"
              >
                <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>IN BAG · VIEW CART</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleAddToCart}
                disabled={!selectedVariant || !isSelectedVariantAvailable || isCartLoading}
                className="flex-1 h-12 font-sans uppercase tracking-wider font-bold text-xs rounded-lg active:scale-[0.98] transition-[background-color,opacity,transform] flex items-center justify-center gap-2 border-2 border-on-surface bg-on-surface text-surface hover:bg-on-surface/90 disabled:border-outline-variant disabled:bg-surface-container-low disabled:text-on-surface-variant disabled:cursor-not-allowed cursor-pointer"
              >
                {isCartLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ShoppingBag className="w-4 h-4" />
                )}
                <span>
                  {isCartLoading ? "ADDING..." : !isSelectedVariantAvailable ? "UNAVAILABLE" : isGuest ? "SIGN IN TO ADD TO CART" : "ADD TO CART"}
                </span>
              </button>
            )}
          </div>
          {selectedVariant && isSelectedVariantAvailable && maxOrderQty !== null && maxOrderQty > 0 && quantity >= maxOrderQty && (
            <p className="text-xs font-medium text-amber-700" role="status">
              Maximum available quantity ({maxOrderQty}) reached for this option.
            </p>
          )}

          {/* Row 2: Instant Buy Now (High-Impact Primary CTA) */}
          <button
            type="button"
            onClick={handleBuyNow}
            disabled={!selectedVariant || !isSelectedVariantAvailable || isBuyNowLoading}
            className="w-full h-12 bg-brand text-white font-sans uppercase tracking-wider font-bold text-xs rounded-lg hover:bg-brand-hover active:scale-[0.98] transition-[background-color,transform,opacity] flex items-center justify-center gap-2 shadow-sm disabled:bg-outline-variant disabled:text-on-surface-variant disabled:cursor-not-allowed cursor-pointer"
          >
            {isBuyNowLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
            <span>
              {isBuyNowLoading
                ? "PROCESSING..."
                : !isSelectedVariantAvailable
                  ? "CURRENTLY UNAVAILABLE"
                  : isGuest
                    ? "SIGN IN TO BUY NOW"
                    : "BUY NOW · EXPRESS CHECKOUT →"}
            </span>
          </button>
          <p className="text-center font-sans text-xs text-on-surface-variant pt-2 leading-relaxed">
            {isGuest ? "Sign in required to order · " : ""}No COD · Prepaid via Razorpay / UPI · {STORE_DISPATCH_PROMISE}
          </p>
        </div>

        {/* ─── Details Block with Tabs ─── */}
        <div className="pt-2 border-t border-outline-variant/30">
          <div
            role="tablist"
            aria-label="Product Details"
            className="flex border-b border-outline-variant/30 gap-1 sm:gap-2 overflow-x-auto no-scrollbar"
          >
            {[
              { id: "description", label: "Description" },
              { id: "specifications", label: "Specifications" },
              { id: "delivery", label: "Delivery & Returns" },
              { id: "care", label: "Care" },
            ].map((tab) => (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={activeDetailsTab === tab.id}
                onClick={() => setActiveDetailsTab(tab.id as typeof activeDetailsTab)}
                className={`font-sans text-xs uppercase tracking-wider py-3 px-3 sm:px-4 border-b-2 font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  activeDetailsTab === tab.id
                    ? "border-on-surface text-on-surface"
                    : "border-transparent text-on-surface-variant hover:text-on-surface"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="py-2">
            <div
              role="tabpanel"
              hidden={activeDetailsTab !== "description"}
              className={
                activeDetailsTab === "description"
                  ? "text-xs sm:text-sm text-on-surface-variant leading-relaxed font-body-sm space-y-3 pt-2"
                  : "hidden"
              }
            >
              <p>{descriptionIntro}</p>
              {deduplicatedBullets.length > 0 && (
                <ul className="list-disc list-inside space-y-1.5 pt-1">
                  {deduplicatedBullets.map((bullet, idx) => (
                    <li key={idx}>{bullet}</li>
                  ))}
                </ul>
              )}
            </div>

            <div
              role="tabpanel"
              hidden={activeDetailsTab !== "specifications"}
              className={activeDetailsTab === "specifications" ? "pt-2 overflow-hidden" : "hidden"}
            >
              {(() => {
                const specRows: Array<{ label: string; value: string }> = [];
                const fabricVal = product.fabric?.trim() || product.material?.trim();
                if (fabricVal) specRows.push({ label: "Fabric", value: fabricVal });
                if (product.gsm && product.gsm > 0) specRows.push({ label: "Fabric Weight", value: `${product.gsm} GSM` });
                if (product.pattern?.trim()) specRows.push({ label: "Pattern", value: product.pattern.trim() });
                if (product.fit?.trim()) specRows.push({ label: "Fit", value: product.fit.replace(/_/g, " ") });
                if (product.specifications?.collarType?.trim()) specRows.push({ label: "Collar", value: product.specifications.collarType.trim() });
                if (product.specifications?.closureType?.trim()) specRows.push({ label: "Closure", value: product.specifications.closureType.trim() });
                if (product.specifications?.pocketCount?.trim()) specRows.push({ label: "Pockets", value: product.specifications.pocketCount.trim() });
                if (product.specifications?.lining?.trim()) specRows.push({ label: "Inner Lining", value: product.specifications.lining.trim() });
                if (product.specifications?.sleeveType?.trim()) specRows.push({ label: "Sleeves", value: product.specifications.sleeveType.trim() });
                if (product.specifications?.occasion?.trim()) specRows.push({ label: "Occasion", value: product.specifications.occasion.trim() });
                if (product.specifications?.modelInfo?.trim()) specRows.push({ label: "Model", value: product.specifications.modelInfo.trim() });
                if (product.countryOfOrigin?.trim()) specRows.push({ label: "Origin", value: product.countryOfOrigin.trim() });

                if (specRows.length === 0) {
                  return (
                    <p className="text-xs sm:text-sm text-on-surface-variant leading-relaxed font-body-sm">
                      Refer to the product description and Size Guide for garment measurements and styling details.
                    </p>
                  );
                }

                return (
                  <table className="w-full text-xs font-sans">
                    <tbody className="divide-y divide-outline-variant/20">
                      {specRows.map((row) => (
                        <tr key={row.label}>
                          <td className="py-2.5 pr-4 text-on-surface-variant uppercase font-semibold w-1/3 sm:w-1/4">
                            {row.label}
                          </td>
                          <td className="py-2.5 text-on-surface font-semibold">{row.value}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                );
              })()}
            </div>

            <div
              role="tabpanel"
              hidden={activeDetailsTab !== "delivery"}
              className={
                activeDetailsTab === "delivery"
                  ? "text-xs sm:text-sm text-on-surface-variant leading-relaxed font-body-sm space-y-4 pt-2"
                  : "hidden"
              }
            >
              <div>
                <h4 className="font-sans text-xs uppercase font-bold text-on-surface tracking-wider mb-1">
                  Shipping &amp; Delivery
                </h4>
                <p>
                  {STORE_DISPATCH_PROMISE}. {formatFreeShippingRule(freeShippingThreshold)}; orders below that carry a flat ₹{Math.round(standardShippingFee).toLocaleString("en-IN")} shipping fee. Estimated delivery: {STORE_DELIVERY_ESTIMATE}.
                </p>
              </div>
              <div>
                <h4 className="font-sans text-xs uppercase font-bold text-on-surface tracking-wider mb-1">
                  7-Day Easy Returns &amp; Exchanges
                </h4>
                <p>
                  7-day easy returns for unworn, unwashed garments with original tags intact. Submit a return from My Orders; after pickup and quality check the refund is credited within 5–7 business days and you can re-order the right size. For a direct size swap without re-ordering, raise a &apos;Size Exchange &amp; Returns&apos; support ticket.
                </p>
              </div>
            </div>

            <div
              role="tabpanel"
              hidden={activeDetailsTab !== "care"}
              className={
                activeDetailsTab === "care"
                  ? "text-xs sm:text-sm text-on-surface-variant leading-relaxed font-body-sm pt-2"
                  : "hidden"
              }
            >
              {Array.isArray(product.careInstructions) && product.careInstructions.length > 0 ? (
                <ul className="list-disc list-inside space-y-1.5">
                  {product.careInstructions.map((instruction, idx) => (
                    <li key={idx}>{instruction}</li>
                  ))}
                </ul>
              ) : (
                <p>
                  Gentle care recommended to preserve fabric structure and colour. Hand wash cold with mild detergent or dry clean; dry in shade and warm iron on reverse.
                </p>
              )}
            </div>
          </div>
        </div>

      </div>
    </div>

    {/* ─── Customer Reviews & Photo Showcase Section ─── */}
    <ProductReviewsSection productId={product._id} initialReviewCount={product.reviewCount || 0} />

    {/* ─── Frequently Asked Questions Section ─── */}
    <section className="w-full mt-8 sm:mt-12 pt-8 sm:pt-12 border-t border-outline-variant/40 max-w-container-max mx-auto">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12">
        {/* Left Column: Heading & Eyebrow */}
        <div className="lg:col-span-4 space-y-6">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <span className="w-2 h-2 rounded-full bg-on-surface" />
              <span className="font-sans text-xs uppercase tracking-[0.08em] text-on-surface-variant font-bold">
                PRODUCT HELP &amp; ADVICE
              </span>
            </div>
            <h2 className="font-headline-lg text-2xl sm:text-3xl font-semibold text-on-surface tracking-normal">
              Frequently Asked Questions
            </h2>
            <p className="font-body-md text-xs sm:text-sm text-on-surface-variant mt-2 leading-relaxed">
              Clear details regarding chest measurements, sizing guidance, and encrypted payment options for {product.name}.
            </p>
          </div>
        </div>

        {/* Right Column: Interactive Accordion */}
        <div className="lg:col-span-8 space-y-3.5">
          {productFaqs.map((faq, idx) => {
            const isOpen = openFaqIndex === idx;
            const isSizing = faq.q.toLowerCase().includes("size");
            const TopicIcon = isSizing ? Ruler : ShieldCheck;
            const topicLabel = isSizing ? "SIZING & FIT GUIDE" : "SECURE PAYMENTS & UPI";

            return (
              <div
                key={idx}
                className={`rounded-2xl border transition-[border-color,box-shadow] duration-200 overflow-hidden bg-surface-container-lowest ${
                  isOpen
                    ? "border-on-surface/40 shadow-xs ring-1 ring-on-surface/5 border-l-4 border-l-on-surface"
                    : "border-outline-variant/30 hover:border-outline-variant/70"
                }`}
              >
                <button
                  type="button"
                  onClick={() => setOpenFaqIndex(isOpen ? null : idx)}
                  aria-expanded={isOpen}
                  aria-controls={`faq-answer-${idx}`}
                  className="w-full p-5 sm:p-6 flex items-center justify-between text-left gap-4 cursor-pointer group"
                >
                  <div className="flex flex-col gap-1.5 items-start text-left min-w-0 pr-2">
                    <span className="inline-flex items-center gap-1.5 font-sans text-xs uppercase font-semibold tracking-wider text-on-surface-variant bg-surface-container px-2 py-0.5 rounded-sm">
                      <TopicIcon className="w-3 h-3 text-on-surface-variant" />
                      <span>{topicLabel}</span>
                    </span>
                    <h3 className="font-headline-sm text-base sm:text-lg font-bold text-on-surface group-hover:text-on-surface transition-colors">
                      {faq.q}
                    </h3>
                  </div>
                  <span
                    className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-[color,background-color,transform] duration-300 ${
                      isOpen
                        ? "rotate-180 bg-on-surface text-white"
                        : "bg-surface-container text-on-surface-variant group-hover:bg-on-surface group-hover:text-white"
                    }`}
                  >
                    <ChevronDown className="w-4 h-4" />
                  </span>
                </button>

                <div
                  id={`faq-answer-${idx}`}
                  className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                    isOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
                  }`}
                >
                  <div className="overflow-hidden">
                    <div className="px-5 sm:px-6 pb-6 pt-1 text-on-surface-variant text-xs sm:text-sm leading-relaxed border-t border-outline-variant/15 font-body-md space-y-3">
                      <p>{faq.a}</p>
                      {isSizing && (
                        <div className="pt-1">
                          <Link
                            href="/support"
                            className="inline-flex items-center gap-1 font-sans text-xs font-bold text-on-surface hover:text-brand transition-colors"
                          >
                            <span>Still unsure? Contact sizing desk →</span>
                          </Link>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>

    {/* ─── Recommended Products Section ─── */}
    <PDPRecommendations
      recommendations={recommendations}
      recommendationTitle={recommendationTitle}
      productName={product.name}
    />

    {/* ─── Sticky Mobile Action Bar (<1024px) ─── */}
    <div
      data-pdp-sticky-bar="true"
      className="fixed bottom-0 left-0 right-0 z-50 bg-surface-container-lowest/95 backdrop-blur-md border-t border-outline-variant/30 p-2.5 px-4 shadow-[0_-8px_24px_rgba(0,0,0,0.08)] lg:hidden pb-safe [transform:translate3d(0,0,0)] will-change-transform"
    >
      {showGuestWishlistPrompt && isGuest && (
        <div
          role="status"
          className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-on-surface px-3 py-2 text-white max-w-lg mx-auto"
        >
          <span className="text-xs font-body-sm">
            Sign in to save this piece to your wishlist.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <Link
              href={`/login?redirect=${encodeURIComponent(currentProductPath)}&reason=wishlist`}
              className="rounded bg-surface px-2.5 py-1 font-sans text-xs font-semibold text-on-surface"
            >
              Sign In &rarr;
            </Link>
            <button
              type="button"
              onClick={() => setShowGuestWishlistPrompt(false)}
              aria-label="Dismiss sign in notice"
              className="p-0.5 text-white/80 hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between gap-3 max-w-lg mx-auto">
        {/* Price & Selection summary */}
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1.5 font-price-lg">
            <span className="font-bold text-on-surface text-base sm:text-lg tabular-nums">
              ₹{currentPrice.toLocaleString("en-IN")}
            </span>
            {displayMrp && displayMrp > currentPrice && (
              <span className="text-xs font-sans text-on-surface-variant line-through tabular-nums">
                ₹{displayMrp.toLocaleString("en-IN")}
              </span>
            )}
          </div>
          <p className="font-sans text-xs text-on-surface-variant truncate flex items-center gap-1">
            {pendingSwitch && <Loader2 className="w-3 h-3 animate-spin text-primary shrink-0" />}
            <span className="truncate">
              {formatColorLabel(selectedColor)} · {selectedSize ? `Size ${selectedSize}` : "Select Size"}
            </span>
          </p>
        </div>

        {/* Quick Actions */}
        <div className="flex items-center gap-2 shrink-0">
          {isInCart ? (
            <button
              type="button"
              onClick={() => router.push("/cart")}
              className="h-11 px-3 sm:px-4 bg-emerald-50 border border-emerald-600 text-emerald-950 font-sans text-xs uppercase tracking-wider font-bold rounded-lg hover:bg-emerald-100 active:scale-95 transition-[background-color,transform] flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5 text-emerald-600" />
              <span>IN BAG</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleAddToCart}
              disabled={!selectedVariant || !isSelectedVariantAvailable || isCartLoading}
              className="h-11 px-3 sm:px-4 bg-on-surface border border-on-surface text-surface font-sans text-xs uppercase tracking-wider font-bold rounded-lg hover:bg-on-surface/90 active:scale-95 transition-[background-color,transform,opacity] flex items-center justify-center gap-1.5 disabled:border-outline-variant disabled:bg-surface-container-low disabled:text-on-surface-variant cursor-pointer"
            >
              {isCartLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShoppingBag className="w-3.5 h-3.5" />}
              <span>{!isSelectedVariantAvailable ? "UNAVAILABLE" : isGuest ? "SIGN IN TO ADD" : "ADD TO CART"}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleBuyNow}
            disabled={!selectedVariant || !isSelectedVariantAvailable || isBuyNowLoading}
            className="h-11 px-4 sm:px-5 bg-brand text-white font-sans text-xs uppercase tracking-wider font-bold rounded-lg shadow-sm hover:bg-brand-hover active:scale-95 transition-[background-color,transform,opacity] flex items-center justify-center gap-1.5 disabled:bg-outline-variant disabled:text-on-surface-variant cursor-pointer"
          >
            {isBuyNowLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
            <span>{!isSelectedVariantAvailable ? "UNAVAILABLE" : isGuest ? "SIGN IN TO BUY" : "BUY NOW"}</span>
          </button>
        </div>
      </div>
    </div>
      <SizeGuideModal
        isOpen={isSizeGuideOpen}
        onClose={() => setIsSizeGuideOpen(false)}
        sizeGuideTable={product.sizeGuideTable}
        availableSizes={sizes}
        isSleeveless={/nehru|waistcoat|coti|vest|sleeveless|modi\s*jacket/i.test(product.name || "")}
      />
      <ProductShareModal
        isOpen={isShareOpen}
        onClose={handleCloseShare}
        productName={product.name}
        productUrl={shareUrl}
        price={currentPrice}
        image={currentGalleryImages[0] || product.images?.[0]}
      />
      <FlyToTarget
        flight={flyFlight}
        onComplete={handleFlyComplete}
        onBagClick={() => router.push("/cart")}
      />
    </>
  );
}
