"use client";

import Link from "next/link";
import { MobileBackButton } from "@/components/ui/MobileBackButton";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { Trash2, ShoppingBag, ShieldCheck, Heart } from "lucide-react";
import { useCartStore } from "@/store/useCartStore";
import { useAuthStore } from "@/store/useAuthStore";
import { useWishlistStore } from "@/store/useWishlistStore";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { optimizeCloudinaryUrl } from "@/lib/imageUtils";
import { api } from "@/lib/api";
import { toast } from "sonner";

const SignInRequiredState = dynamic(
  () => import("@/components/auth/SignInRequiredState").then((m) => m.SignInRequiredState),
  { ssr: false }
);

export default function CartPage() {
  const router = useRouter();
  const { isAuthenticated, isLoading: authLoading } = useAuthStore();
  const { items, summary, coupon, useLoyaltyPoints, setUseLoyaltyPoints, isLoading, fetchCart, updateQuantity, removeItem, applyCoupon, removeCoupon } = useCartStore();
  const { toggleWishlist, isInWishlist } = useWishlistStore();
  
  const [movingToWishlist, setMovingToWishlist] = useState<string | null>(null);
  const [couponCodeInput, setCouponCodeInput] = useState("");
  const [couponError, setCouponError] = useState("");
  const [couponLoading, setCouponLoading] = useState(false);
  const [loyaltyBalance, setLoyaltyBalance] = useState<number>(0);
  const [loyaltyEarnRatePercent, setLoyaltyEarnRatePercent] = useState<number | null>(null);

  // Parallel fetch on mount: initiate cart fetch immediately
  // alongside the auth check with skipAuthExpired flag to prevent unauthenticated
  // 401s from triggering an auth-expired redirect to /login.
  useEffect(() => {
    fetchCart({ skipAuthExpired: true });
    api
      .get("/store-settings")
      .then((res) => {
        if (res.data?.success && typeof res.data.data?.customerLoyaltyEarnPercent === "number") {
          setLoyaltyEarnRatePercent((prev) => prev ?? res.data.data.customerLoyaltyEarnPercent);
        }
      })
      .catch(() => {});
  }, [fetchCart]);

  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      if (items.length === 0) fetchCart();
      api
        .get("/loyalty/me")
        .then((res) => {
          if (res.data?.success && res.data.data) {
            if (typeof res.data.data.balance === "number") {
              setLoyaltyBalance(Math.max(0, Math.floor(res.data.data.balance)));
            }
            if (typeof res.data.data.earnRatePercent === "number") {
              setLoyaltyEarnRatePercent(res.data.data.earnRatePercent);
            }
          }
        })
        .catch(() => {});
    }
  }, [authLoading, isAuthenticated, items.length, fetchCart]);

  // Track view_cart event on mount
  useEffect(() => {
    if (isAuthenticated && items && items.length > 0) {
      import("@/lib/analytics").then(({ trackEvent }) => {
        trackEvent("view_cart", {
          currency: "INR",
          value: summary.total,
          item_count: items.length,
        });
      });
    }
  }, [isAuthenticated, items, summary.total]);

  if (authLoading || (isLoading && items.length === 0)) {
    return (
      <main id="main-content" tabIndex={-1} className="flex-grow w-full max-w-container-max mx-auto px-margin-mobile md:px-margin-desktop py-6 sm:py-8 md:py-12 pb-28 lg:pb-12 outline-none">
        <div className="flex items-baseline justify-between mb-8 border-b border-outline-variant/30 pb-4">
          <h1 className="font-headline-lg text-2xl sm:text-3xl font-bold text-on-surface uppercase tracking-tight">SHOPPING BAG</h1>
          <div className="h-4 w-16 bg-surface-container rounded animate-pulse" />
        </div>
        <div className="flex flex-col lg:flex-row gap-12">
          <div className="w-full lg:w-2/3 flex flex-col gap-6">
            {[1, 2].map((skeletonIdx) => (
              <div key={skeletonIdx} className="flex gap-3 sm:gap-6 bg-surface-container-lowest border border-outline-variant/20 rounded-lg p-3 sm:p-4 min-h-[160px] animate-pulse">
                <div className="w-20 sm:w-28 md:w-32 aspect-[3/4] rounded bg-surface-container shrink-0" />
                <div className="flex flex-col flex-grow gap-3 justify-between py-1">
                  <div className="space-y-2">
                    <div className="h-5 w-3/4 bg-surface-container rounded" />
                    <div className="h-4 w-1/4 bg-surface-container rounded" />
                  </div>
                  <div className="h-8 w-1/3 bg-surface-container rounded mt-4" />
                </div>
              </div>
            ))}
          </div>
          <div className="w-full lg:w-1/3">
            <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-lg p-6 min-h-[380px] animate-pulse flex flex-col gap-4">
              <div className="h-5 w-36 bg-surface-container rounded mb-2" />
              <div className="h-10 w-full bg-surface-container rounded" />
              <div className="space-y-3 pt-3">
                <div className="h-4 w-full bg-surface-container rounded" />
                <div className="h-4 w-full bg-surface-container rounded" />
                <div className="h-6 w-full bg-surface-container rounded pt-2" />
              </div>
              <div className="h-12 w-full bg-surface-container-high rounded mt-auto" />
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (!isAuthenticated) {
    return <SignInRequiredState context="cart" redirectPath="/cart" />;
  }

  if (!isLoading && items.length === 0) {
    return (
      <main id="main-content" tabIndex={-1} className="flex-grow w-full max-w-container-max mx-auto px-margin-mobile md:px-margin-desktop py-24 flex flex-col items-center justify-center outline-none">
        <div className="w-24 h-24 bg-surface-container rounded-full flex items-center justify-center mb-6 text-on-surface-variant">
          <ShoppingBag className="w-10 h-10" />
        </div>
        <h1 className="font-headline-lg text-2xl sm:text-3xl font-bold text-on-surface mb-3 uppercase tracking-tight">YOUR BAG IS EMPTY</h1>
        <p className="text-on-surface-variant mb-8 text-center max-w-md font-body-sm text-sm">
          Looks like you haven&apos;t added any pieces to your bag yet. Discover our tailored Nehru jackets and core menswear collection.
        </p>
        <Link href="/shop" className="px-8 py-3.5 bg-brand text-white rounded-md font-sans text-xs font-bold uppercase tracking-wider hover:bg-brand-hover transition-colors shadow-sm">
          EXPLORE COLLECTION
        </Link>
      </main>
    );
  }

  const handleMoveToWishlist = async (productId: string, variantId: string, cartItemId?: string) => {
    setMovingToWishlist(variantId);
    try {
      if (!isInWishlist(productId, variantId)) {
        await toggleWishlist(productId, variantId);
      }
      await removeItem(productId, variantId, cartItemId);
    } catch (error: unknown) {
      console.error("Failed to move to wishlist", error);
      const errMsg =
        (error as { response?: { data?: { message?: string } }; message?: string })?.response?.data?.message ||
        (error instanceof Error ? error.message : "") ||
        "Failed to move item to wishlist. Please try again.";
      toast.error(errMsg);
    } finally {
      setMovingToWishlist(null);
    }
  };

  const handleApplyCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!couponCodeInput.trim()) return;
    setCouponLoading(true);
    setCouponError("");
    try {
      await applyCoupon(couponCodeInput.trim());
      setCouponCodeInput("");
    } catch (err: unknown) {
      let msg = "Invalid coupon code";
      if (err && typeof err === "object" && "message" in err && typeof err.message === "string") {
        msg = err.message;
      }
      setCouponError(msg);
    } finally {
      setCouponLoading(false);
    }
  };

  const handleRemoveCoupon = async () => {
    setCouponLoading(true);
    setCouponError("");
    try {
      await removeCoupon();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } }; message?: string })?.response?.data?.message ||
        (err instanceof Error ? err.message : "") ||
        "Failed to remove coupon";
      setCouponError(msg);
      toast.error(msg);
    } finally {
      setCouponLoading(false);
    }
  };

  const handleUpdateQuantity = async (productId: string, variantId: string, nextQty: number) => {
    try {
      await updateQuantity(productId, variantId, nextQty);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } }; message?: string })?.response?.data?.message ||
        (err instanceof Error ? err.message : "") ||
        "Failed to update item quantity";
      toast.error(msg);
    }
  };

  const handleRemoveItem = async (productId: string, variantId: string, cartItemId?: string) => {
    try {
      await removeItem(productId, variantId, cartItemId);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } }; message?: string })?.response?.data?.message ||
        (err instanceof Error ? err.message : "") ||
        "Failed to remove item";
      toast.error(msg);
    }
  };

  const payableBeforePoints = Math.max(0, Math.round(summary.total));
  const maxRedeemablePoints = Math.max(0, Math.floor(payableBeforePoints) - 1);
  const loyaltyPointsApplied =
    useLoyaltyPoints && loyaltyBalance > 0
      ? Math.min(loyaltyBalance, maxRedeemablePoints)
      : 0;
  const finalPayableTotal = Math.max(0, payableBeforePoints - loyaltyPointsApplied);

  const earnableOrderSubtotal = Math.max(
    0,
    Math.round(summary.subtotal) - Math.round(summary.discount || 0) - loyaltyPointsApplied
  );
  const estimatedEarnPoints =
    loyaltyEarnRatePercent !== null
      ? Math.floor(earnableOrderSubtotal * (loyaltyEarnRatePercent / 100))
      : 0;

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex-grow w-full max-w-container-max mx-auto px-margin-mobile md:px-margin-desktop py-6 sm:py-8 md:py-12 pb-28 lg:pb-12 outline-none"
    >
      <div className="lg:hidden mb-1">
        <MobileBackButton fallbackHref="/shop" label="Back" />
      </div>
      <div className="flex items-baseline justify-between mb-5 sm:mb-8 border-b border-outline-variant/30 pb-3 sm:pb-4">
        <h1 className="font-headline-lg text-2xl sm:text-3xl font-bold text-on-surface uppercase tracking-tight">SHOPPING BAG</h1>
        <span className="font-sans text-xs text-on-surface-variant font-bold uppercase tabular-nums">{items.length} ITEM{items.length !== 1 ? 'S' : ''}</span>
      </div>
      
      <div className="flex flex-col lg:flex-row gap-8 lg:gap-12">
        {/* Cart Items */}
        <div className="w-full lg:w-2/3 flex flex-col gap-3.5 sm:gap-5">
          {items.map((item, idx) => {
            const itemHref = item.productId?.slug
              ? `/shop/${item.productId.slug}${item.variantDetails?.color ? `?color=${encodeURIComponent(item.variantDetails.color)}` : ''}`
              : "/shop";

            const unitPriceInRupees = item.unitPrice || item.productId?.basePrice || 0;
            const rawImg = item.isCustomized
              ? (item.customizationSnapshot?.previewImage || "/placeholder.jpg")
              : (item.variantDetails?.image || item.productId?.images?.[0] || "/placeholder.jpg");
            const optimizedThumbnail = rawImg.startsWith("http") ? optimizeCloudinaryUrl(rawImg, 240) : rawImg;

            return (
              <div key={`${item.productId._id}-${item.variantId}-${idx}`} className={`flex gap-3 sm:gap-5 bg-surface-container-lowest border border-outline-variant/20 rounded-lg p-2.5 sm:p-4 ${!item.isAvailable ? 'opacity-70' : ''}`}>
                <Link href={itemHref} className="w-16 sm:w-24 md:w-28 aspect-[3/4] relative rounded overflow-hidden shrink-0 self-start bg-surface-container">
                  <Image
                    src={optimizedThumbnail}
                    alt={item.productId.name}
                    fill
                    priority={idx === 0}
                    loading={idx === 0 ? "eager" : "lazy"}
                    fetchPriority={idx === 0 ? "high" : "auto"}
                    sizes="(max-width: 640px) 64px, (max-width: 768px) 96px, 112px"
                    className="object-cover"
                  />
                </Link>

                {/* Product Info */}
                <div className="flex flex-col flex-grow min-w-0">
                  <div className="flex justify-between items-start gap-2 sm:gap-4">
                    <Link href={itemHref} className="font-headline-sm text-sm sm:text-base leading-snug text-on-surface hover:text-primary transition-colors line-clamp-2">
                      {item.productId.name} {item.isCustomized && "(Custom)"}
                    </Link>
                    <span className="font-price-lg text-sm sm:text-base text-on-surface whitespace-nowrap tabular-nums shrink-0">
                      ₹{unitPriceInRupees.toLocaleString("en-IN")} {item.isCustomized && <span className="text-xs font-normal text-on-surface-variant">/pc</span>}
                    </span>
                  </div>
                  
                  <div className="text-xs sm:text-sm text-on-surface-variant mt-1">
                    {item.isCustomized && item.customConfigurations ? (
                      item.customConfigurations.map((config: any, cIdx: number) => (
                        <div key={cIdx} className="flex flex-col gap-0.5 mt-1">
                          <p className="font-bold text-on-surface">Color: {config.color}</p>
                          <p className="text-xs">Sizes: {config.sizeDistribution.map((d: any) => `${d.size} (${d.quantity})`).join(', ')}</p>
                        </div>
                      ))
                    ) : (
                      <p className="flex flex-wrap items-center gap-x-2">
                        {item.variantDetails?.color && <span>Color: {item.variantDetails.color}</span>}
                        {item.variantDetails?.color && item.variantDetails?.size && <span aria-hidden="true" className="text-outline-variant">·</span>}
                        {item.variantDetails?.size && <span>Size: {item.variantDetails.size}</span>}
                      </p>
                    )}
                    {!item.isAvailable && <p className="text-error font-bold mt-0.5">Out of stock</p>}
                  </div>

                  <div className="mt-auto pt-2.5 sm:pt-4 flex flex-wrap justify-between items-center gap-2">
                    {/* Quantity */}
                    {item.isCustomized ? (
                      <div className="flex flex-col gap-1">
                        <span className="font-bold text-on-surface text-xs sm:text-sm tabular-nums">Total Qty: {item.quantity}</span>
                        <Link 
                          href={itemHref}
                          className="text-primary text-xs font-bold uppercase hover:underline"
                        >
                          View Item Details
                        </Link>
                      </div>
                    ) : (
                      <div className="flex items-center border border-outline-variant/50 rounded h-8 sm:h-10 bg-surface-container-lowest">
                        <button 
                          disabled={isLoading || !item.isAvailable || item.quantity <= 1}
                          onClick={() => handleUpdateQuantity(item.productId._id, item.variantId, item.quantity - 1)}
                          className="px-2.5 sm:px-3 text-on-surface-variant hover:text-primary active:scale-[0.95] transition-transform duration-150 disabled:opacity-30 h-full cursor-pointer"
                          aria-label="Decrease quantity"
                        >-</button>
                        <span className="font-bold text-on-surface text-xs sm:text-sm px-1.5 sm:px-2 min-w-[1.5rem] sm:min-w-[2rem] text-center tabular-nums">{item.quantity}</span>
                        <button 
                          disabled={isLoading || !item.isAvailable || item.quantity >= item.variantDetails.stock}
                          onClick={() => handleUpdateQuantity(item.productId._id, item.variantId, item.quantity + 1)}
                          className="px-2.5 sm:px-3 text-on-surface-variant hover:text-primary active:scale-[0.95] transition-transform duration-150 disabled:opacity-30 h-full cursor-pointer"
                          aria-label="Increase quantity"
                        >+</button>
                      </div>
                    )}

                    {/* Actions */}
                    <div className="flex items-center gap-1.5 sm:gap-3 text-xs font-sans">
                      <button 
                        disabled={isLoading || movingToWishlist === item.variantId}
                        onClick={() => handleMoveToWishlist(item.productId._id, item.variantId, item._id)}
                        className="flex items-center gap-1 text-on-surface-variant hover:text-primary active:scale-[0.97] transition-colors disabled:opacity-50 py-1 px-1.5 sm:py-1.5 sm:px-2 rounded-md hover:bg-surface-container cursor-pointer"
                      >
                        <Heart className="w-3.5 h-3.5" /> 
                        <span>{movingToWishlist === item.variantId ? 'MOVING...' : 'WISHLIST'}</span>
                      </button>
                      <button 
                        disabled={isLoading}
                        onClick={() => handleRemoveItem(item.productId._id, item.variantId, item._id)}
                        className="flex items-center gap-1 text-on-surface-variant hover:text-error active:scale-[0.97] transition-colors disabled:opacity-50 py-1 px-1.5 sm:py-1.5 sm:px-2 rounded-md hover:bg-surface-container cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> 
                        <span>REMOVE</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Order Summary */}
        <div className="w-full lg:w-1/3">
          <div className="bg-surface-container-lowest border border-outline-variant/20 rounded-lg p-6 sticky top-24">
            <h2 className="font-headline-sm text-on-surface mb-6">Order Summary</h2>

            {/* Coupon Code Box */}
            <div className="mb-6 pb-6 border-b border-outline-variant/20">
              <label className="block font-sans text-xs font-bold text-on-surface mb-2 uppercase">Promo / Coupon Code</label>
              {coupon ? (
                <div className="flex items-center justify-between bg-primary-container/20 border border-primary/30 p-3 rounded text-sm">
                  <div>
                    <span className="font-bold text-primary font-mono">{coupon.code}</span>
                    <p className="text-xs text-on-surface-variant">Discount applied</p>
                  </div>
                  <button onClick={handleRemoveCoupon} disabled={couponLoading} className="text-xs text-error font-sans hover:underline">
                    REMOVE
                  </button>
                </div>
              ) : (
                <form onSubmit={handleApplyCoupon} className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Enter code (e.g. SUMMER30)"
                    value={couponCodeInput}
                    onChange={(e) => setCouponCodeInput(e.target.value.toUpperCase())}
                    className="flex-1 bg-surface border border-outline-variant/50 rounded px-3 py-2 text-sm font-mono uppercase focus:outline-none focus:border-primary"
                  />
                  <button type="submit" disabled={couponLoading || !couponCodeInput.trim()} className="px-4 bg-surface-container-high border border-outline-variant rounded font-sans text-xs font-bold text-on-surface hover:bg-primary hover:text-on-primary transition-colors disabled:opacity-40">
                    APPLY
                  </button>
                </form>
              )}
              {couponError && <p className="text-xs text-error mt-2 font-body-sm">{couponError}</p>}
            </div>
            
            <div className="space-y-4 text-sm mb-6">
              <div className="flex justify-between text-on-surface-variant">
                <span>Subtotal</span>
                <span className="font-bold text-on-surface">
                  ₹{Math.round(summary.subtotal).toLocaleString("en-IN")}
                </span>
              </div>
              {summary.discount > 0 && (
                <div className="flex justify-between text-primary">
                  <span>Coupon Discount</span>
                  <span className="font-bold">
                    -₹{Math.round(summary.discount).toLocaleString("en-IN")}
                  </span>
                </div>
              )}
              {typeof summary.freeShippingThreshold === "number" &&
                summary.freeShippingThreshold > 0 &&
                summary.subtotal > 0 &&
                summary.shipping > 0 &&
                summary.freeShippingThreshold - (summary.subtotal - summary.discount) > 0 && (
                  <div className="rounded border border-primary/25 bg-primary/5 px-3 py-2 font-sans text-xs text-primary">
                    Add ₹
                    {Math.ceil(
                      summary.freeShippingThreshold - (summary.subtotal - summary.discount)
                    ).toLocaleString("en-IN")}{" "}
                    more for free delivery
                  </div>
                )}
              <div className="flex justify-between text-on-surface-variant">
                <span>Shipping</span>
                <span className="font-bold text-on-surface">
                  {summary.shipping === 0 ? "Free" : `₹${Math.round(summary.shipping).toLocaleString("en-IN")}`}
                </span>
              </div>

              {loyaltyBalance > 0 && (
                <div className="rounded-lg border border-outline-variant/40 bg-surface-container/40 p-3">
                  <label className="flex items-start gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={useLoyaltyPoints}
                      onChange={(e) => setUseLoyaltyPoints(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-outline-variant text-primary focus:ring-primary"
                    />
                    <div className="flex-1 min-w-0">
                      <span className="block text-sm font-semibold text-on-surface">
                        Use your reward points
                      </span>
                      <span className="block text-xs text-on-surface-variant tabular-nums">
                        Available balance: {loyaltyBalance.toLocaleString("en-IN")} pts (₹{loyaltyBalance.toLocaleString("en-IN")})
                      </span>
                    </div>
                  </label>
                </div>
              )}

              {loyaltyPointsApplied > 0 && (
                <div className="flex justify-between text-emerald-700 font-medium tabular-nums">
                  <span>Reward points applied</span>
                  <span>-₹{loyaltyPointsApplied.toLocaleString("en-IN")}</span>
                </div>
              )}

              <div className="flex justify-between text-on-surface-variant border-t border-outline-variant/20 pt-4 mt-4">
                <span className="font-bold text-base text-on-surface">Total</span>
                <span className="font-price-lg text-lg text-on-surface">
                  ₹{finalPayableTotal.toLocaleString("en-IN")}
                </span>
              </div>
              <p className="text-xs text-on-surface-variant text-right">(Inclusive of all taxes)</p>
            </div>

            {estimatedEarnPoints > 0 && (
              <div className="mb-5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-800 tabular-nums">
                <div className="flex items-center justify-between gap-2">
                  <span>Estimated reward</span>
                  <span className="font-bold">
                    ~+{estimatedEarnPoints.toLocaleString("en-IN")} pts (₹
                    {estimatedEarnPoints.toLocaleString("en-IN")})
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-emerald-700/90">
                  Credits after delivery &amp; 7-day return window
                </p>
              </div>
            )}

            <button 
              onClick={() => router.push('/checkout')}
              disabled={isLoading || items.some(i => !i.isAvailable)}
              className="w-full h-12 bg-brand text-white font-sans text-xs uppercase tracking-wider font-bold rounded-md shadow-sm hover:bg-brand-hover transition-all disabled:opacity-50 disabled:cursor-not-allowed mb-4 flex items-center justify-center"
            >
              PROCEED TO CHECKOUT &rarr;
            </button>

            <div className="flex items-center gap-2 text-xs text-on-surface-variant justify-center">
              <ShieldCheck className="w-4 h-4" />
              <span>100% Secure Checkout</span>
            </div>
          </div>
        </div>
      </div>

      {/* Mobile Sticky Checkout Action Bar */}
      <div className="fixed bottom-0 left-0 right-0 z-40 bg-surface/95 backdrop-blur-md border-t border-outline-variant/30 p-3 px-4 shadow-[0_-8px_24px_rgba(0,0,0,0.08)] lg:hidden pb-safe">
        <div className="flex items-center justify-between gap-4 max-w-md mx-auto">
          <div>
            <p className="font-sans text-xs text-on-surface-variant uppercase">Subtotal</p>
            <p className="font-price-lg text-lg font-bold text-on-surface">
              ₹{finalPayableTotal.toLocaleString("en-IN")}
            </p>
          </div>
          <button
            onClick={() => router.push('/checkout')}
            disabled={isLoading || items.some((i) => !i.isAvailable)}
            className="flex-1 max-w-[220px] h-11 bg-brand text-white font-sans text-xs uppercase tracking-wider font-bold rounded-lg shadow-sm hover:bg-brand-hover active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center gap-1.5"
          >
            <span>CHECKOUT</span>
            <span>&rarr;</span>
          </button>
        </div>
      </div>
    </main>
  );
}
