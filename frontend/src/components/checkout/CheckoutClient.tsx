"use client";

import { useAddressStore } from "@/store/useAddressStore";
import { useCartStore } from "@/store/useCartStore";
import { useOrderStore } from "@/store/useOrderStore";
import { useAuthStore } from "@/store/useAuthStore";
import { SignInRequiredState } from "@/components/auth/SignInRequiredState";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { MobileBackButton } from "@/components/ui/MobileBackButton";
import { CheckCircle2, Circle, Plus, X, BadgeCheck, MapPin, Truck, Lock } from "lucide-react";
import Image from "next/image";

import { api } from "@/lib/api";
import { formatCityStatePin, cleanAddressLine, normalizeIndianPhoneInput } from "@/lib/addressFormat";
import { INDIAN_STATES_AND_UTS, lookupIndianPincode } from "@/lib/indianStates";
import { resolveCheckoutVerificationRoute } from "@/lib/checkoutRouting";
import { canPlaceCheckoutOrder, getCheckoutCartState } from "@/lib/checkoutUtils";
import { STORE_DELIVERY_ESTIMATE, STORE_DISPATCH_PROMISE } from "@/lib/storeSettingsDefaults";
import { optimizeCloudinaryUrl } from "@/lib/imageUtils";
import { loadFormDraft, saveFormDraft, clearFormDraft } from "@/lib/formDraft";
import { toast } from "sonner";

function loadRazorpayScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") {
      resolve(false);
      return;
    }
    if ((window as any).Razorpay) {
      resolve(true);
      return;
    }
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]'
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(true), { once: true });
      existing.addEventListener("error", () => {
        existing.remove();
        resolve(false);
      }, { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => {
      script.remove();
      resolve(false);
    };
    document.body.appendChild(script);
  });
}

function CheckoutSkeleton() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex-grow w-full max-w-container-max mx-auto px-margin-mobile md:px-margin-desktop py-6 sm:py-8 md:py-12 pb-28 lg:pb-12 grid grid-cols-1 lg:grid-cols-12 gap-gutter outline-none"
    >
      <h1 className="sr-only">Checkout</h1>

      {/* Left Column: Checkout Steps Skeleton */}
      <div className="lg:col-span-7 xl:col-span-8 flex flex-col gap-8">
        {/* Step 1: Address Skeleton */}
        <section className="bg-surface-container-lowest p-6 md:p-8 border border-outline-variant/20 rounded-lg shadow-sm min-h-[320px]">
          <div className="flex items-center justify-between mb-6 border-b border-outline-variant/20 pb-4">
            <div className="flex items-center gap-2">
              <span className="flex items-center justify-center w-8 h-8 rounded-full bg-surface-container text-on-surface-variant text-sm font-bold animate-pulse">1</span>
              <div className="h-6 w-36 bg-surface-container rounded animate-pulse" />
            </div>
            <div className="w-6 h-6 rounded-full bg-surface-container animate-pulse" />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-lg p-5 border border-outline-variant/30 bg-surface-container-low/50 min-h-[160px] animate-pulse" />
            <div className="rounded-lg p-5 border border-outline-variant/30 bg-surface-container-low/50 min-h-[160px] animate-pulse hidden md:block" />
          </div>
          <div className="mt-6 flex items-center gap-4">
            <div className="h-10 w-40 bg-surface-container rounded-lg animate-pulse" />
            <div className="h-4 w-28 bg-surface-container rounded animate-pulse" />
          </div>
        </section>

        {/* Step 2: Delivery Method Skeleton */}
        <section className="bg-surface-container-lowest p-6 md:p-8 border border-outline-variant/30 rounded-lg min-h-[140px]">
          <div className="flex items-center justify-between mb-4 border-b border-outline-variant/20 pb-4">
            <div className="flex items-center gap-2">
              <span className="flex items-center justify-center w-7 h-7 rounded-full bg-surface-container text-on-surface-variant text-xs font-bold font-sans animate-pulse">2</span>
              <div className="h-5 w-32 bg-surface-container rounded animate-pulse" />
            </div>
            <div className="h-5 w-24 bg-surface-container rounded animate-pulse" />
          </div>
          <div className="p-4 rounded-md border border-outline-variant/30 bg-surface-container-low min-h-[64px] animate-pulse" />
        </section>

        {/* Step 3: Payment Method Skeleton */}
        <section className="bg-surface-container-lowest p-6 md:p-8 border border-outline-variant/30 rounded-lg min-h-[160px]">
          <div className="flex items-center justify-between mb-4 border-b border-outline-variant/20 pb-4">
            <div className="flex items-center gap-2">
              <span className="flex items-center justify-center w-7 h-7 rounded-full bg-surface-container text-on-surface-variant text-xs font-bold font-sans animate-pulse">3</span>
              <div className="h-5 w-32 bg-surface-container rounded animate-pulse" />
            </div>
            <div className="h-5 w-24 bg-surface-container rounded animate-pulse" />
          </div>
          <div className="p-4 rounded-md border border-outline-variant/30 bg-surface-container-low min-h-[80px] animate-pulse" />
        </section>
      </div>

      {/* Right Column: Order Summary Skeleton */}
      <div className="lg:col-span-5 xl:col-span-4">
        <div className="sticky top-32">
          <div className="bg-surface-container-lowest p-6 md:p-8 border border-outline-variant/20 rounded-lg shadow-sm min-h-[460px] flex flex-col gap-4">
            <div className="h-6 w-36 bg-surface-container rounded animate-pulse mb-2 border-b border-outline-variant/20 pb-4" />
            <div className="flex gap-4 items-center animate-pulse">
              <div className="w-16 h-20 bg-surface-container rounded shrink-0" />
              <div className="flex-grow space-y-2">
                <div className="h-4 w-3/4 bg-surface-container rounded" />
                <div className="h-3 w-1/2 bg-surface-container rounded" />
              </div>
              <div className="h-5 w-16 bg-surface-container rounded" />
            </div>
            <div className="space-y-3 pt-4 border-t border-outline-variant/20">
              <div className="h-4 w-full bg-surface-container rounded animate-pulse" />
              <div className="h-4 w-full bg-surface-container rounded animate-pulse" />
              <div className="h-4 w-full bg-surface-container rounded animate-pulse" />
              <div className="h-6 w-full bg-surface-container rounded animate-pulse pt-2" />
            </div>
            <div className="h-14 w-full bg-surface-container-high rounded-md animate-pulse mt-auto" />
            <div className="h-4 w-48 bg-surface-container rounded animate-pulse mx-auto mt-2" />
          </div>
        </div>
      </div>
    </main>
  );
}

export function CheckoutClient() {
  const router = useRouter();
  const { user, isAuthenticated, isLoading: authLoading } = useAuthStore();
  const { addresses, fetchAddresses, createAddress, isLoading: isLoadingAddresses } = useAddressStore();
  const { items, summary, fetchCart, useLoyaltyPoints, setUseLoyaltyPoints, isLoading: isLoadingCart } = useCartStore();
  const { createOrder, isLoading: isLoadingOrder } = useOrderStore();
  
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [isPaymentProcessing, setIsPaymentProcessing] = useState(false);
  const [checkoutSessionIdempotencyKey, setCheckoutSessionIdempotencyKey] = useState(() => {
    if (typeof window !== "undefined") {
      const saved = sessionStorage.getItem("checkout_idempotency_key");
      if (saved) return saved;
      const fresh = `idemp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
      sessionStorage.setItem("checkout_idempotency_key", fresh);
      return fresh;
    }
    return `idemp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  });
  const [paymentRetryOrder, setPaymentRetryOrder] = useState<{ _id: string; orderNumber: string; total: number } | null>(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = sessionStorage.getItem("checkout_retry_order");
        return saved ? JSON.parse(saved) : null;
      } catch {
        return null;
      }
    }
    return null;
  });
  const [loyaltyBalance, setLoyaltyBalance] = useState<number>(0);
  const [loyaltyEarnRatePercent, setLoyaltyEarnRatePercent] = useState<number | null>(null);
  const [serviceability, setServiceability] = useState<{ serviceable: boolean; codAvailable: boolean; estimatedDays?: number; postalCode?: string } | null>(null);
  const [serviceabilityFailed, setServiceabilityFailed] = useState(false);
  const [gstPublicSummary, setGstPublicSummary] = useState<{
    registrationMode?: string;
    confirmedByOwnerOrCA?: boolean;
    restrictInterstateOutwardSupply?: boolean;
    supplierState?: string;
    supplierStateCode?: string;
  } | null>(null);
  const [isAddAddressOpen, setIsAddAddressOpen] = useState(false);
  const [newAddrForm, setNewAddrForm] = useState({
    fullName: "",
    phone: "",
    alternatePhone: "",
    addressLine1: "",
    addressLine2: "",
    city: "",
    state: "",
    postalCode: "",
    country: "India",
    landmark: "",
    addressType: "HOME" as "HOME" | "WORK" | "OTHER",
  });
  const [newAddrErrors, setNewAddrErrors] = useState<Record<string, string>>({});
  const [isSavingAddr, setIsSavingAddr] = useState(false);
  const hasRestoredAddrDraftRef = useRef(false);
  const hasPrefilledUserAddrRef = useRef(false);

  useEffect(() => {
    const draft = loadFormDraft<typeof newAddrForm>("checkout_new_address");
    if (draft) {
      setNewAddrForm((prev) => ({ ...prev, ...draft }));
    }
    hasRestoredAddrDraftRef.current = true;
  }, []);

  useEffect(() => {
    if (!user || hasPrefilledUserAddrRef.current) return;
    hasPrefilledUserAddrRef.current = true;
    const defaultName = user.name?.trim() || "";
    const defaultPhone = normalizeIndianPhoneInput(user.phone);
    if (!defaultName && !defaultPhone) return;
    setNewAddrForm((prev) => ({
      ...prev,
      fullName: prev.fullName || defaultName,
      phone: prev.phone || defaultPhone,
    }));
  }, [user]);

  useEffect(() => {
    if (!hasRestoredAddrDraftRef.current) return;
    saveFormDraft("checkout_new_address", newAddrForm);
  }, [newAddrForm]);

  const handleSaveNewAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    const errors: Record<string, string> = {};
    if (!newAddrForm.fullName.trim()) errors.fullName = "Name is required";
    const cleanP = newAddrForm.phone.replace(/\D/g, "");
    if (!cleanP || cleanP.length !== 10 || !/^[6-9]\d{9}$/.test(cleanP)) {
      errors.phone = "Enter a valid 10-digit mobile number";
    }
    const cleanAlt = newAddrForm.alternatePhone.replace(/\D/g, "");
    if (cleanAlt) {
      if (cleanAlt.length !== 10 || !/^[6-9]\d{9}$/.test(cleanAlt)) {
        errors.alternatePhone = "Enter a valid 10-digit Indian mobile";
      } else if (cleanAlt === cleanP) {
        errors.alternatePhone = "Alternate number must be different from primary";
      }
    }
    if (!newAddrForm.addressLine1.trim()) errors.addressLine1 = "Address line 1 is required";
    if (!newAddrForm.city.trim()) errors.city = "City is required";
    if (!newAddrForm.state.trim()) errors.state = "State is required";
    const cleanPin = newAddrForm.postalCode.replace(/\D/g, "");
    if (!cleanPin || cleanPin.length !== 6) errors.postalCode = "Enter a 6-digit PIN code";

    if (Object.keys(errors).length > 0) {
      setNewAddrErrors(errors);
      return;
    }

    setIsSavingAddr(true);
    try {
      const saved = await createAddress({
        fullName: newAddrForm.fullName.trim(),
        phone: cleanP,
        alternatePhone: cleanAlt || undefined,
        addressLine1: newAddrForm.addressLine1.trim(),
        addressLine2: newAddrForm.addressLine2.trim() || undefined,
        city: newAddrForm.city.trim(),
        state: newAddrForm.state.trim(),
        postalCode: cleanPin,
        country: "India",
        landmark: newAddrForm.landmark.trim() || undefined,
        addressType: newAddrForm.addressType,
        isDefault: addresses.length === 0,
      });
      if (saved?._id) {
        setSelectedAddressId(saved._id);
      }
      clearFormDraft("checkout_new_address");
      setIsAddAddressOpen(false);
      setNewAddrForm({
        fullName: user?.name?.trim() || "",
        phone: normalizeIndianPhoneInput(user?.phone),
        alternatePhone: "",
        addressLine1: "",
        addressLine2: "",
        city: "",
        state: "",
        postalCode: "",
        country: "India",
        landmark: "",
        addressType: "HOME",
      });
      setNewAddrErrors({});
    } catch {
      setNewAddrErrors({ general: "Failed to save address. Please check fields." });
    } finally {
      setIsSavingAddr(false);
    }
  };

  // Parallel fetch on mount: initiate address and cart fetches immediately
  // alongside the auth check with skipAuthExpired flag to prevent unauthenticated
  // 401s from triggering an auth-expired redirect to /login.
  useEffect(() => {
    fetchAddresses({ skipAuthExpired: true });
    fetchCart({ skipAuthExpired: true });
  }, [fetchAddresses, fetchCart]);

  useEffect(() => {
    api
      .get("/store-settings")
      .then((res) => {
        if (res.data?.success && typeof res.data.data?.customerLoyaltyEarnPercent === "number") {
          setLoyaltyEarnRatePercent((prev) => prev ?? res.data.data.customerLoyaltyEarnPercent);
        }
        if (res.data?.success && res.data.data?.gstPublicSummary) {
          setGstPublicSummary(res.data.data.gstPublicSummary);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      if (addresses.length === 0) fetchAddresses();
      if (items.length === 0) fetchCart();
      api
        .get("/loyalty/me")
        .then((res) => {
          if (res.data?.success) {
            if (typeof res.data.data?.balance === "number") {
              setLoyaltyBalance(res.data.data.balance);
            }
            if (typeof res.data.data?.earnRatePercent === "number") {
              setLoyaltyEarnRatePercent(res.data.data.earnRatePercent);
            }
          }
        })
        .catch(() => {});
    }
  }, [authLoading, isAuthenticated, addresses.length, items.length, fetchAddresses, fetchCart]);

  // Track begin_checkout event on mount
  useEffect(() => {
    if (items && items.length > 0) {
      import("@/lib/analytics").then(({ trackBeginCheckout }) => {
        trackBeginCheckout(summary.total, items.length);
      });
    }
  }, [items, summary.total]);

  useEffect(() => {
    if (addresses.length > 0 && !selectedAddressId) {
      const defaultAddress = addresses.find(a => a.isDefault);
      if (defaultAddress) {
        setSelectedAddressId(defaultAddress._id);
      } else {
        setSelectedAddressId(addresses[0]._id);
      }
    }
  }, [addresses, selectedAddressId]);

  useEffect(() => {
    const selected = addresses.find(a => a._id === selectedAddressId);
    if (selected && selected.postalCode) {
      setServiceabilityFailed(false);
      api.get(`/shipping/serviceability?postalCode=${selected.postalCode}`)
        .then(res => {
          if (res.data?.success) {
            setServiceability(res.data.data);
            setServiceabilityFailed(false);
          } else {
            setServiceability(null);
            setServiceabilityFailed(true);
          }
        })
        .catch(() => {
          setServiceability(null);
          setServiceabilityFailed(true);
        });
    }
  }, [addresses, selectedAddressId]);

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

  const buildItemSignature = (list: any[] | undefined): string =>
    (list || [])
      .map((it) => {
        const pid = typeof it?.productId === "object" && it?.productId?._id ? it.productId._id : String(it?.productId || "");
        const vid = String(it?.variantId || "");
        const qty = Number(it?.quantity || 0);
        return `${pid}:${vid}:${qty}`;
      })
      .sort()
      .join("|");

  const cartItemSignature = buildItemSignature(items);

  // Rotate checkout idempotency key and clear cached retry order if address, loyalty, total, or items change
  const checkoutFingerprint = `${selectedAddressId || ""}|${loyaltyPointsApplied}|${summary.total}|${cartItemSignature}`;
  useEffect(() => {
    if (typeof window === "undefined" || !selectedAddressId) return;
    const prev = sessionStorage.getItem("checkout_fingerprint");
    if (prev && prev !== checkoutFingerprint) {
      const freshKey = `idemp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
      sessionStorage.setItem("checkout_idempotency_key", freshKey);
      sessionStorage.removeItem("checkout_retry_order");
      setCheckoutSessionIdempotencyKey(freshKey);
      setPaymentRetryOrder(null);
    }
    sessionStorage.setItem("checkout_fingerprint", checkoutFingerprint);
  }, [checkoutFingerprint, selectedAddressId]);

  const isUnserviceable = Boolean((serviceability && !serviceability.serviceable) || serviceabilityFailed);

  const handlePlaceOrder = async () => {
    if (!selectedAddressId || isPaymentProcessing || isLoadingOrder) return;
    if (serviceabilityFailed) {
      toast.error("Could not verify delivery for this pincode. Please try again.");
      return;
    }
    if (isUnserviceable) {
      toast.error("Delivery is currently unavailable for the selected pincode.");
      return;
    }
    try {
      setIsPaymentProcessing(true);
      
      // 1. Create Internal Order (refetch & validate any cached retry order first)
      let order = paymentRetryOrder;
      let activeIdempotencyKey = checkoutSessionIdempotencyKey;
      if (order) {
        let retryValid = false;
        try {
          const checkRes = await api.get(`/orders/${order._id}`);
          const freshOrder = checkRes.data?.data;
          const freshSig = buildItemSignature(freshOrder?.items);
          if (
            freshOrder &&
            freshOrder.status === "PENDING" &&
            Math.round(Number(freshOrder.total)) === Math.round(finalPayableTotal) &&
            freshSig === cartItemSignature
          ) {
            order = freshOrder;
            retryValid = true;
          }
        } catch {
          retryValid = false;
        }
        if (!retryValid) {
          order = null;
          setPaymentRetryOrder(null);
          activeIdempotencyKey = `idemp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
          setCheckoutSessionIdempotencyKey(activeIdempotencyKey);
          if (typeof window !== "undefined") {
            sessionStorage.removeItem("checkout_retry_order");
            sessionStorage.setItem("checkout_idempotency_key", activeIdempotencyKey);
          }
        }
      }
      if (!order) {
        order = await createOrder(
          selectedAddressId,
          activeIdempotencyKey,
          useLoyaltyPoints && loyaltyPointsApplied > 0
            ? { useLoyaltyPoints: true, requestedLoyaltyPoints: loyaltyPointsApplied }
            : undefined
        );
        setPaymentRetryOrder(order);
        if (typeof window !== "undefined") {
          sessionStorage.setItem("checkout_retry_order", JSON.stringify({ _id: order._id, orderNumber: order.orderNumber, total: order.total }));
        }
      }

      // Track payment_initiated event
      import("@/lib/analytics").then(({ trackEvent }) => {
        trackEvent("payment_initiated", {
          order_id: order.orderNumber,
          value: order.total,
          currency: "INR",
        });
      });
      
      // 2. Create Razorpay Order
      const res = await api.post('/payments/create-order', { orderId: order._id });
      const rpData = res.data.data;

      // 3. Open Razorpay Checkout
      const options = {
        key: rpData.keyId,
        amount: rpData.amount,
        currency: rpData.currency,
        name: rpData.name,
        description: rpData.description,
        order_id: rpData.razorpayOrderId,
        handler: async function (response: any) {
          try {
            // 4. Verify Payment Server-Side
            const verifyRes = await api.post('/payments/verify', {
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_order_id: response.razorpay_order_id,
              razorpay_signature: response.razorpay_signature
            });
            const verifyBody = verifyRes.data;
            // Refresh cart
            await fetchCart();
            // Route conditionally based on payment confirmation vs pending verification
            const dest = resolveCheckoutVerificationRoute(order._id, {
              status: verifyRes.status,
              data: verifyBody?.data,
            });
            if (dest.alertMessage) {
              toast.info(dest.alertMessage);
            }
            if (typeof window !== "undefined") {
              sessionStorage.removeItem("checkout_idempotency_key");
              sessionStorage.removeItem("checkout_retry_order");
              sessionStorage.removeItem("checkout_fingerprint");
            }
            router.push(dest.path);
          } catch (verifyError) {
            console.error('Verification failed', verifyError);
            import("@/lib/analytics").then(({ trackEvent }) => {
              trackEvent("payment_failed", {
                order_id: order.orderNumber,
                value: order.total,
                currency: "INR",
              });
            });
            toast.error("Payment verification failed. If money was deducted, it will be refunded.");
            router.push(`/account/orders/${order._id}`);
          }
        },
        modal: {
          ondismiss: async function () {
            setIsPaymentProcessing(false);
            import("@/lib/analytics").then(({ trackEvent }) => {
              trackEvent("payment_cancelled", {
                order_id: order.orderNumber,
                value: order.total,
                currency: "INR",
              });
            });
            await fetchCart();
            toast.info("Payment was cancelled. Your items are still in your cart.");
          }
        },
        prefill: {
          name: addresses.find(a => a._id === selectedAddressId)?.fullName || '',
          contact: addresses.find(a => a._id === selectedAddressId)?.phone || ''
        },
        theme: {
          color: "#0F172A" // Primary color
        }
      };

      // Ensure Razorpay SDK is loaded on demand before opening checkout modal
      let hasRazorpay = typeof window !== 'undefined' && !!(window as any).Razorpay;
      if (!hasRazorpay) {
        hasRazorpay = await loadRazorpayScript();
      }

      if (hasRazorpay && typeof window !== 'undefined' && (window as any).Razorpay) {
        const rzp = new (window as any).Razorpay(options);
        
        rzp.on('payment.failed', async function (response: any) {
          console.error('[RAZORPAY PAYMENT FAILED]', response.error);
          toast.error(`Payment failed: ${response.error?.description || 'Transaction declined.'} Your items are still in your cart.`);
          setIsPaymentProcessing(false);
          await fetchCart();
        });

        rzp.open();
      } else {
        console.error("[CHECKOUT ERROR] Razorpay SDK script failed to load or is blocked.");
        toast.error("Payment gateway checkout SDK could not be loaded. Please disable ad-blockers or check your connection.");
        setIsPaymentProcessing(false);
      }

    } catch (error: any) {
      console.error("[CHECKOUT INITIALIZATION ERROR]", error);
      const apiMessage = error.response?.data?.message || "Failed to initialize payment gateway. Please try again.";
      toast.error(apiMessage);
      setIsPaymentProcessing(false);
    }
  };

  // 1. Initial auth verification - display layout-matching skeleton to prevent layout shift (CLS)
  if (authLoading) {
    return <CheckoutSkeleton />;
  }

  // 2. Unauthenticated state - redirect to login / sign-in prompt
  if (!isAuthenticated) {
    return <SignInRequiredState context="checkout" redirectPath="/checkout" />;
  }

  // 3. Cart loading state - keep the skeleton until cart items arrive
  if (isLoadingCart && items.length === 0) {
    return <CheckoutSkeleton />;
  }

  // 4. Empty cart guard - prompt to continue shopping
  if (items.length === 0) {
    return (
      <main id="main-content" tabIndex={-1} className="min-h-dvh flex flex-col items-center justify-center outline-none">
        <h1 className="font-headline-lg text-headline-lg mb-4">Your cart is empty</h1>
        <button onClick={() => router.push('/shop')} className="bg-brand text-white font-sans text-xs uppercase font-bold px-6 py-3 rounded hover:bg-brand-hover transition-colors">
          Continue Shopping
        </button>
      </main>
    );
  }

  return (
    <>
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-grow w-full max-w-container-max mx-auto px-margin-mobile md:px-margin-desktop pt-4 sm:pt-6 md:pt-8 pb-28 lg:pb-12 grid grid-cols-1 lg:grid-cols-12 gap-gutter outline-none"
      >
        <h1 className="lg:col-span-12 font-headline-lg text-2xl sm:text-3xl font-bold text-on-surface tracking-[-0.02em] leading-tight">
          Checkout
        </h1>
        <div className="lg:hidden -mb-4">
          <MobileBackButton fallbackHref="/cart" label="Back to Bag" />
        </div>
      {/* Left Column: Checkout Steps */}
      <div className="lg:col-span-7 xl:col-span-8 flex flex-col gap-8">
        
        {/* Address Section */}
        <section className="bg-surface-container-lowest p-6 md:p-8 border border-outline-variant/20 rounded-lg shadow-sm">
          <div className="flex items-center justify-between mb-6 border-b border-outline-variant/20 pb-4">
            <h2 className="font-headline-sm text-headline-sm flex items-center gap-2">
              <span className="flex items-center justify-center w-8 h-8 rounded-full bg-secondary text-white text-sm font-bold">1</span>
              Delivery Address
            </h2>
            <CheckCircle2 className="text-primary w-6 h-6" />
          </div>

          {isLoadingAddresses && addresses.length === 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-lg p-5 border border-outline-variant/30 bg-surface-container-low/50 min-h-[160px] animate-pulse" />
              <div className="rounded-lg p-5 border border-outline-variant/30 bg-surface-container-low/50 min-h-[160px] animate-pulse hidden md:block" />
            </div>
          ) : addresses.length === 0 ? (
            <div className="text-center py-6">
              <p className="mb-4 text-sm text-on-surface-variant">You have no saved delivery addresses.</p>
              <button
                type="button"
                onClick={() => setIsAddAddressOpen(true)}
                className="bg-brand text-white font-sans text-xs uppercase font-bold px-6 py-2.5 rounded-lg hover:bg-brand-hover transition-colors"
              >
                + Add Delivery Address
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {addresses.map(address => {
                const isSelected = selectedAddressId === address._id;
                return (
                  <div
                    key={address._id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedAddressId(address._id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedAddressId(address._id);
                      }
                    }}
                    className={`rounded-lg p-5 cursor-pointer relative transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${isSelected ? 'border-2 border-primary bg-surface-container-low/30' : 'border border-outline-variant/50 hover:border-outline-variant group'}`}
                  >
                    <div className="absolute top-4 right-4">
                      {isSelected ? (
                        <CheckCircle2 className="text-primary w-5 h-5 fill-primary/20" />
                      ) : (
                        <Circle className="text-on-surface-variant w-5 h-5 group-hover:text-primary" />
                      )}
                    </div>
                    <h3 className="font-headline-sm text-headline-sm text-base mb-1">{address.fullName}</h3>
                    <p className="font-body-sm text-body-sm text-on-surface-variant mb-4">
                      {cleanAddressLine(address.addressLine1)},<br/>
                      {address.addressLine2 && <>{cleanAddressLine(address.addressLine2)},<br/></>}
                      {formatCityStatePin(address)}<br/>
                      Phone: +91 {address.phone}
                      {address.alternatePhone && (
                        <>
                          <br />
                          <span className="text-xs text-on-surface-variant font-sans">Alt: +91 {address.alternatePhone}</span>
                        </>
                      )}
                    </p>
                  </div>
                );
              })}
            </div>
          )}

          {serviceability && (
            <div className={`mt-4 p-4 rounded-xl text-xs font-medium flex items-center gap-3 border ${
              serviceability.serviceable 
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800' 
                : 'bg-red-50 border-red-200 text-red-800'
            }`}>
              {serviceability.serviceable ? (
                <BadgeCheck className="w-4 h-4 shrink-0 text-emerald-700" />
              ) : (
                <MapPin className="w-4 h-4 shrink-0 text-red-700" />
              )}
              <div>
                {serviceability.serviceable ? (
                  <>
                    <strong className="block font-bold">
                      Standard Express Delivery ({serviceability.estimatedDays ? `${serviceability.estimatedDays} Business Days` : STORE_DELIVERY_ESTIMATE})
                    </strong>
                    <span>Prepaid online payments supported via Razorpay (UPI, Cards, NetBanking &amp; Wallets).</span>
                  </>
                ) : (
                  <>
                    <strong className="block font-bold">Unserviceable Pincode</strong>
                    <span>Standard courier delivery is currently unavailable for postal code {serviceability.postalCode}.</span>
                  </>
                )}
              </div>
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => setIsAddAddressOpen(true)}
              className="inline-flex items-center gap-2 bg-on-surface hover:bg-secondary text-white font-sans text-xs uppercase tracking-wider font-bold px-4 py-2.5 rounded-lg transition-all shadow-sm"
            >
              <Plus className="w-4 h-4" />
              ADD NEW ADDRESS
            </button>
            <button
              type="button"
              onClick={() => router.push('/account/addresses?redirect=/checkout')}
              className="flex items-center gap-1.5 text-primary font-sans text-xs font-bold hover:underline"
            >
              MANAGE ADDRESSES
            </button>
          </div>
        </section>

        {/* Delivery Section */}
        <section className="bg-surface-container-lowest p-6 md:p-8 border border-outline-variant/30 rounded-lg">
          <div className="flex items-center justify-between mb-4 border-b border-outline-variant/20 pb-4">
            <h2 className="font-headline-sm text-base md:text-lg font-bold flex items-center gap-2 text-on-surface">
              <span className="flex items-center justify-center w-7 h-7 rounded-full bg-secondary text-white text-xs font-bold font-sans">2</span>
              Delivery Method
            </h2>
            <span className="font-sans text-xs text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded font-bold uppercase">
              STANDARD EXPRESS
            </span>
          </div>
          <div className="p-4 rounded-md border border-outline-variant/40 bg-surface-container-low flex items-start gap-3 text-xs font-sans">
            <Truck className="w-4 h-4 text-primary shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-bold text-on-surface">Express Courier Delivery (Trusted Logistics Partners)</p>
              <p className="text-on-surface-variant">{STORE_DISPATCH_PROMISE} from our primary studio. Estimated delivery: {STORE_DELIVERY_ESTIMATE}.</p>
            </div>
          </div>
        </section>

        {/* Payment Section */}
        <section className="bg-surface-container-lowest p-6 md:p-8 border border-outline-variant/30 rounded-lg">
          <div className="flex items-center justify-between mb-4 border-b border-outline-variant/20 pb-4">
            <h2 className="font-headline-sm text-base md:text-lg font-bold flex items-center gap-2 text-on-surface">
              <span className="flex items-center justify-center w-7 h-7 rounded-full bg-secondary text-white text-xs font-bold font-sans">3</span>
              Payment Method
            </h2>
            <span className="font-sans text-xs text-primary bg-primary/10 px-2 py-0.5 rounded font-bold uppercase">
              RAZORPAY SECURED
            </span>
          </div>
          <div className="space-y-3">
            <div className="p-4 rounded-md border-2 border-primary bg-primary/5 flex items-start gap-3 text-xs font-sans">
              <CheckCircle2 className="w-5 h-5 text-primary shrink-0 mt-0.5" />
              <div className="space-y-1.5">
                <p className="font-bold text-on-surface">Online Prepaid Payment (Razorpay)</p>
                <p className="text-on-surface-variant">
                  Pay securely with UPI (Google Pay, PhonePe, Paytm, BHIM), Debit/Credit Cards (Visa, MasterCard, RuPay), NetBanking, or Wallets. You will choose your exact method inside the Razorpay checkout popup.
                </p>
              </div>
            </div>
            <p className="text-xs font-sans text-on-surface-variant px-1">
              Note: Cash on Delivery (COD) is currently unavailable — all orders are prepaid online.
            </p>
          </div>
        </section>
        </div>

      {/* Right Column: Order Summary */}
      <div className="lg:col-span-5 xl:col-span-4">
        <div className="sticky top-32">
          <div className="bg-surface-container-lowest p-6 md:p-8 border border-outline-variant/20 rounded-lg shadow-[0_12px_40px_rgba(15,23,42,0.08)]">
            <h3 className="font-headline-sm text-headline-sm mb-6 pb-4 border-b border-outline-variant/20">Order Summary</h3>
            
            {/* Items */}
            <div className="flex flex-col gap-4 mb-6 pb-6 border-b border-outline-variant/20 max-h-[40vh] overflow-y-auto">
              {items.map((item, idx) => {
                const formatPriceInINR = (amount: number): string => {
                  if (!amount) return "0";
                  return Math.round(amount).toLocaleString("en-IN");
                };

                const sizeDistributionText = item.isCustomized && item.customConfigurations
                  ? item.customConfigurations.map((c: any) => c.sizeDistribution?.map((d: any) => `${d.size} (${d.quantity})`).join(', ')).join('; ')
                  : '';

                const rawImg = item.isCustomized
                  ? (item.customizationSnapshot?.previewImage || item.variantDetails?.image || item.productId?.images?.[0] || '/logo.png')
                  : (item.variantDetails?.image || item.productId?.images?.[0] || '/logo.png');
                const optimizedThumb = rawImg.startsWith("http") ? optimizeCloudinaryUrl(rawImg, 600) : rawImg;

                return (
                  <div key={idx} className="flex gap-4 items-center">
                    <div className="w-16 h-20 bg-surface-container-low rounded flex-shrink-0 relative overflow-hidden border border-outline-variant/10">
                      <Image
                        src={optimizedThumb}
                        alt={item.productId?.name || "Product"}
                        fill
                        priority={idx === 0}
                        loading={idx === 0 ? "eager" : "lazy"}
                        fetchPriority={idx === 0 ? "high" : "auto"}
                        sizes="64px"
                        className="object-cover"
                      />
                    </div>
                    <div className="flex-grow">
                      <h4 className="font-body-sm text-body-sm font-semibold">{item.productId.name} {item.isCustomized && "(Custom)"}</h4>
                      <p className="font-sans text-xs text-on-surface-variant mt-1">
                        QTY: {item.quantity}
                        {sizeDistributionText ? ` | SIZES: ${sizeDistributionText}` : (
                          <>
                            {item.variantDetails?.color ? ` | COLOR: ${item.variantDetails.color}` : ''}
                            {item.variantDetails?.size ? ` | SIZE: ${item.variantDetails.size}` : ''}
                          </>
                        )}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-sans text-label-caps font-bold">₹{formatPriceInINR(item.lineTotal)}</p>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Totals */}
            <div className="flex flex-col gap-3 font-body-sm text-body-sm mb-6">
              <div className="flex justify-between">
                <span className="text-on-surface-variant">Subtotal</span>
                <span>₹{((): string => {
                  const amt = summary.subtotal;
                  return Math.round(amt).toLocaleString("en-IN");
                })()}</span>
              </div>
              {summary.discount > 0 && (
                <div className="flex justify-between text-primary">
                  <span className="text-on-surface-variant">Discount</span>
                  <span>-₹{((): string => {
                    const amt = summary.discount;
                    return Math.round(amt).toLocaleString("en-IN");
                  })()}</span>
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
              <div className="flex justify-between">
                <span className="text-on-surface-variant">Shipping</span>
                <span className="text-primary">{summary.shipping === 0 ? 'FREE' : `₹${Math.round(summary.shipping).toLocaleString("en-IN")}`}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-on-surface-variant">Taxes (GST)</span>
                <span className="text-on-surface-variant">
                  {summary.tax > 0 ? `₹${Math.round(summary.tax).toLocaleString("en-IN")}` : "Included in prices"}
                </span>
              </div>

              {loyaltyBalance > 0 && (
                <div className="rounded-lg border border-outline-variant/40 bg-surface-container/40 p-3 mt-1">
                  <label className="flex items-start gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={useLoyaltyPoints}
                      disabled={Boolean(paymentRetryOrder)}
                      onChange={(e) => setUseLoyaltyPoints(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-outline-variant text-primary focus:ring-primary"
                    />
                    <div className="flex-1 min-w-0">
                      <span className="block text-sm font-semibold text-on-surface">
                        Use your reward points
                      </span>
                      <span className="block text-xs text-on-surface-variant tabular-nums">
                        Available balance: {loyaltyBalance.toLocaleString("en-IN")} pts (₹{loyaltyBalance.toLocaleString("en-IN")}) · ₹1 minimum payable online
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
            </div>

            <div className="flex justify-between items-end border-t border-outline-variant/20 pt-4 mb-4">
              <span className="font-headline-sm text-headline-sm">Total</span>
              <span className="font-price-lg text-price-lg font-bold text-2xl text-on-surface tabular-nums">
                ₹{finalPayableTotal.toLocaleString("en-IN")}
              </span>
            </div>

            {estimatedEarnPoints > 0 && (
              <div className="mb-5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-800 tabular-nums">
                <div className="flex items-center justify-between gap-2">
                  <span>Estimated reward</span>
                  <span className="font-bold">
                    ~+{estimatedEarnPoints.toLocaleString("en-IN")} pts (₹{estimatedEarnPoints.toLocaleString("en-IN")})
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-emerald-700/90">
                  Credits after delivery &amp; 7-day return window
                </p>
              </div>
            )}

            {(() => {
              const selAddr = addresses.find((a) => a._id === selectedAddressId);
              const isCompositionBlocked =
                Boolean(gstPublicSummary?.restrictInterstateOutwardSupply) &&
                Boolean(gstPublicSummary?.supplierState) &&
                Boolean(selAddr?.state) &&
                selAddr!.state.trim().toLowerCase() !== gstPublicSummary!.supplierState!.trim().toLowerCase();
              const cartState = getCheckoutCartState(items, finalPayableTotal);
              const canPlace = canPlaceCheckoutOrder({
                items,
                finalPayableTotal,
                selectedAddressId,
                isUnserviceable,
                isLoadingOrder,
                isPaymentProcessing,
                isCompositionBlocked,
              });
              return (
                <>
                  {!cartState.canCheckout && cartState.blockReason && (
                    <div className="mb-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2.5 text-xs text-red-900 space-y-2">
                      <p className="font-semibold">{cartState.blockReason}</p>
                      <div className="flex flex-wrap gap-3">
                        <Link href="/cart" className="font-bold underline underline-offset-2 text-red-900">
                          Return to Bag
                        </Link>
                        <Link href="/shop" className="font-bold underline underline-offset-2 text-red-900">
                          Browse Shop
                        </Link>
                      </div>
                    </div>
                  )}
                  {isCompositionBlocked && (
                    <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
                      Inter-state delivery to <strong>{selAddr?.state}</strong> is currently unavailable under GST Composition Scheme rules. Only deliveries within <strong>{gstPublicSummary?.supplierState}</strong> are permitted.
                    </div>
                  )}
                  <button
                    onClick={handlePlaceOrder}
                    disabled={!canPlace}
                    className="w-full bg-brand text-white font-sans text-xs uppercase tracking-wider font-bold py-4 rounded-md hover:bg-brand-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-sm"
                  >
                    {isLoadingOrder || isPaymentProcessing ? "PROCESSING ORDER..." : "PLACE ORDER & PAY →"}
                  </button>
                </>
              );
            })()}
            
            <div className="mt-4 flex items-center justify-center gap-1.5 font-sans text-xs text-on-surface-variant">
              <Lock className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>100% Encrypted Payment via Razorpay</span>
            </div>
          </div>
        </div>
      </div>

      {/* Mobile Sticky Pay Bar */}
      <div className="fixed bottom-0 left-0 right-0 z-40 bg-surface/95 backdrop-blur-md border-t border-outline-variant/30 p-3 px-4 shadow-[0_-8px_24px_rgba(0,0,0,0.08)] lg:hidden pb-safe [transform:translate3d(0,0,0)] will-change-transform">
        <div className="flex items-center justify-between gap-4 max-w-md mx-auto">
          <div>
            <p className="font-sans text-xs text-on-surface-variant uppercase">
              {selectedAddressId ? "Total to Pay" : "Select Address"}
            </p>
            <p className="font-price-lg text-lg font-bold text-on-surface tabular-nums">
              ₹{finalPayableTotal.toLocaleString("en-IN")}
            </p>
          </div>
          {(() => {
            const selAddr = addresses.find((a) => a._id === selectedAddressId);
            const isCompositionBlocked =
              Boolean(gstPublicSummary?.restrictInterstateOutwardSupply) &&
              Boolean(gstPublicSummary?.supplierState) &&
              Boolean(selAddr?.state) &&
              selAddr!.state.trim().toLowerCase() !== gstPublicSummary!.supplierState!.trim().toLowerCase();
            const canPlace = canPlaceCheckoutOrder({
              items,
              finalPayableTotal,
              selectedAddressId,
              isUnserviceable,
              isLoadingOrder,
              isPaymentProcessing,
              isCompositionBlocked,
            });
            return (
              <button
                onClick={handlePlaceOrder}
                disabled={!canPlace}
                className="flex-1 max-w-[220px] h-12 bg-brand text-white font-sans text-xs uppercase tracking-wider font-bold rounded-lg shadow-sm hover:bg-brand-hover active:scale-95 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
              >
                <span>{isPaymentProcessing ? "PROCESSING..." : "PAY & ORDER"}</span>
                <span>&rarr;</span>
              </button>
            );
          })()}
        </div>
      </div>
    </main>
      {/* In-place Add Address Modal for Checkout */}
      {isAddAddressOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-lg bg-surface border border-outline-variant/40 rounded-2xl p-6 sm:p-8 shadow-2xl space-y-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-outline-variant/20 pb-4">
              <h3 className="font-headline-sm text-lg font-bold uppercase text-on-surface">
                Add Delivery Address
              </h3>
              <button
                type="button"
                onClick={() => setIsAddAddressOpen(false)}
                className="p-1.5 text-on-surface-variant hover:text-on-surface rounded-lg hover:bg-surface-container-low transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {newAddrErrors.general && (
              <div className="p-3 bg-red-50 text-red-700 text-xs font-sans rounded-lg border border-red-200">
                {newAddrErrors.general}
              </div>
            )}

            <form onSubmit={handleSaveNewAddress} className="space-y-4">
              <div>
                <label className="block font-sans text-xs text-on-surface-variant uppercase font-bold mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={newAddrForm.fullName}
                  onChange={(e) => setNewAddrForm({ ...newAddrForm, fullName: e.target.value })}
                  className="w-full bg-surface-container-low border border-outline-variant/60 rounded-lg px-3.5 py-2 text-sm focus:outline-none focus:border-on-surface"
                  placeholder="e.g. Arun Kumar"
                />
                {newAddrErrors.fullName && <p className="text-xs text-red-600 mt-1 font-sans">{newAddrErrors.fullName}</p>}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-sans text-xs text-on-surface-variant uppercase font-bold mb-1">
                    Primary Mobile (10 Digits) *
                  </label>
                  <div className="flex">
                    <span className="inline-flex items-center px-2.5 rounded-l-lg border border-r-0 border-outline-variant/60 bg-surface-container-high text-xs font-sans font-bold">+91</span>
                    <input
                      type="tel"
                      required
                      maxLength={10}
                      value={newAddrForm.phone}
                      onChange={(e) => setNewAddrForm({ ...newAddrForm, phone: e.target.value.replace(/\D/g, "") })}
                      className="w-full bg-surface-container-low border border-outline-variant/60 rounded-r-lg px-3 py-2 text-sm font-sans focus:outline-none focus:border-on-surface"
                      placeholder="9876543210"
                    />
                  </div>
                  {newAddrErrors.phone && <p className="text-xs text-red-600 mt-1 font-sans">{newAddrErrors.phone}</p>}
                </div>

                <div>
                  <label className="block font-sans text-xs text-on-surface-variant uppercase font-bold mb-1">
                    Alternate Mobile (Optional)
                  </label>
                  <div className="flex">
                    <span className="inline-flex items-center px-2.5 rounded-l-lg border border-r-0 border-outline-variant/60 bg-surface-container-high text-xs font-sans font-bold">+91</span>
                    <input
                      type="tel"
                      maxLength={10}
                      value={newAddrForm.alternatePhone}
                      onChange={(e) => setNewAddrForm({ ...newAddrForm, alternatePhone: e.target.value.replace(/\D/g, "") })}
                      className="w-full bg-surface-container-low border border-outline-variant/60 rounded-r-lg px-3 py-2 text-sm font-sans focus:outline-none focus:border-on-surface"
                      placeholder="Optional second number"
                    />
                  </div>
                  {newAddrErrors.alternatePhone && <p className="text-xs text-red-600 mt-1 font-sans">{newAddrErrors.alternatePhone}</p>}
                </div>
              </div>

              <div>
                <label className="block font-sans text-xs text-on-surface-variant uppercase font-bold mb-1">
                  House / Flat / Building *
                </label>
                <input
                  type="text"
                  required
                  value={newAddrForm.addressLine1}
                  onChange={(e) => setNewAddrForm({ ...newAddrForm, addressLine1: e.target.value })}
                  className="w-full bg-surface-container-low border border-outline-variant/60 rounded-lg px-3.5 py-2 text-sm focus:outline-none focus:border-on-surface"
                  placeholder="e.g. Flat 302, Green Valley Apartments"
                />
                {newAddrErrors.addressLine1 && <p className="text-xs text-red-600 mt-1 font-sans">{newAddrErrors.addressLine1}</p>}
              </div>

              <div>
                <label className="block font-sans text-xs text-on-surface-variant uppercase font-bold mb-1">
                  Street / Area / Locality
                </label>
                <input
                  type="text"
                  value={newAddrForm.addressLine2}
                  onChange={(e) => setNewAddrForm({ ...newAddrForm, addressLine2: e.target.value })}
                  className="w-full bg-surface-container-low border border-outline-variant/60 rounded-lg px-3.5 py-2 text-sm focus:outline-none focus:border-on-surface"
                  placeholder="e.g. 5th Main, Near City Mall"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-sans text-xs text-on-surface-variant uppercase font-bold mb-1">
                    PIN Code *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={6}
                    value={newAddrForm.postalCode}
                    onChange={(e) => {
                      const val = e.target.value.replace(/\D/g, "");
                      setNewAddrForm((prev) => ({ ...prev, postalCode: val }));
                      if (val.length === 6) {
                        void lookupIndianPincode(val).then((detected) => {
                          if (!detected) return;
                          setNewAddrForm((prev) => {
                            if (prev.postalCode !== val) return prev;
                            return {
                              ...prev,
                              state: detected.state || prev.state,
                              city: prev.city.trim() ? prev.city : detected.city || prev.city,
                            };
                          });
                        });
                      }
                    }}
                    className="w-full bg-surface-container-low border border-outline-variant/60 rounded-lg px-3 py-2 text-sm font-sans focus:outline-none focus:border-on-surface"
                    placeholder="560001"
                  />
                  {newAddrErrors.postalCode && <p className="text-xs text-red-600 mt-1 font-sans">{newAddrErrors.postalCode}</p>}
                </div>

                <div>
                  <label className="block font-sans text-xs text-on-surface-variant uppercase font-bold mb-1">
                    City *
                  </label>
                  <input
                    type="text"
                    required
                    value={newAddrForm.city}
                    onChange={(e) => setNewAddrForm({ ...newAddrForm, city: e.target.value })}
                    className="w-full bg-surface-container-low border border-outline-variant/60 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-on-surface"
                    placeholder="Bengaluru"
                  />
                  {newAddrErrors.city && <p className="text-xs text-red-600 mt-1 font-sans">{newAddrErrors.city}</p>}
                </div>

                <div>
                  <label className="block font-sans text-xs text-on-surface-variant uppercase font-bold mb-1">
                    State *
                  </label>
                  <select
                    required
                    value={newAddrForm.state}
                    onChange={(e) => setNewAddrForm({ ...newAddrForm, state: e.target.value })}
                    className="w-full bg-surface-container-low border border-outline-variant/60 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-on-surface"
                  >
                    <option value="">Select State / UT</option>
                    {INDIAN_STATES_AND_UTS.map((stateName) => (
                      <option key={stateName} value={stateName}>
                        {stateName}
                      </option>
                    ))}
                  </select>
                  {newAddrErrors.state && <p className="text-xs text-red-600 mt-1 font-sans">{newAddrErrors.state}</p>}
                </div>
              </div>

              <div className="pt-3 flex items-center justify-end gap-3 border-t border-outline-variant/20">
                <button
                  type="button"
                  onClick={() => setIsAddAddressOpen(false)}
                  className="px-4 py-2 text-xs font-sans font-bold text-on-surface-variant hover:text-on-surface"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingAddr}
                  className="px-6 py-2.5 bg-brand hover:bg-brand-hover text-white font-sans text-xs uppercase font-bold rounded-lg transition-colors shadow-sm disabled:opacity-50"
                >
                  {isSavingAddr ? "Saving..." : "Save & Deliver Here"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
