"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ReturnRequestModal } from "./ReturnRequestModal";
import { useOrderStore, OrderItemSnapshot } from "@/store/useOrderStore";
import { useAuthStore } from "@/store/useAuthStore";
import { SignInRequiredState } from "@/components/auth/SignInRequiredState";
import {
  getOrderStatusBadges,
  getCustomerOrderPresentation,
  ORDER_STATUS_TONE_CLASSES,
} from "@/lib/orderStatus";
import {
  sortTrackingHistoryNewestFirst,
  getTrackingEventStatusVisual,
  groupTrackingEventsByIstDate,
  formatTrackingIstDateTime,
} from "@/lib/trackingHistory";
import {
  CheckCircle2,
  Package,
  Truck,
  Home,
  MapPin,
  ChevronLeft,
  CreditCard,
  Share2,
  Loader2,
  CircleHelp,
  Download,
  XCircle,
  Clock,
  X,
  AlertTriangle,
} from "lucide-react";
import { ShareTrackingModal } from "@/components/orders/ShareTrackingModal";
import Image from "next/image";
import Script from "next/script";
import { toast } from "sonner";
import { appConfirm } from "@/lib/dialog";
import { api } from "@/lib/api";
import { downloadOrViewInvoicePdf } from "@/lib/invoiceHelper";
import { CustomerMockupReview } from "./CustomerMockupReview";
import { useStoreSettings } from "@/lib/useStoreSettings";
import { formatCityStatePin, cleanAddressLine } from "@/lib/addressFormat";

export function OrderDetailsClient({ orderId }: { orderId: string }) {
  const router = useRouter();
  const { isAuthenticated, isLoading: authLoading } = useAuthStore();
  const { currentOrder, fetchOrder, isLoading } = useOrderStore();
  const [isRetrying, setIsRetrying] = useState(false);
  const [isPaymentStatusUncertain, setIsPaymentStatusUncertain] = useState(false);
  const [hasLoadedPaymentAttemptState, setHasLoadedPaymentAttemptState] = useState(false);
  const [isCheckingPaymentStatus, setIsCheckingPaymentStatus] = useState(false);
  const [isReturnModalOpen, setIsReturnModalOpen] = useState(false);
  const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("CHANGED_MIND");
  const [cancelMode, setCancelMode] = useState<"ENTIRE" | "ITEMS">("ITEMS");
  const [selectedItemQuantities, setSelectedItemQuantities] = useState<Record<string, number>>({});
  const [isCancelling, setIsCancelling] = useState(false);
  const [cancelError, setCancelError] = useState("");

  const { freeShippingThreshold: liveFreeShippingThreshold } = useStoreSettings();
  const [isDownloadingInvoice, setIsDownloadingInvoice] = useState(false);
  const [invoiceFeedback, setInvoiceFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [currentTime] = useState(() => Date.now());
  useEffect(() => {
    try {
      setIsPaymentStatusUncertain(
        window.sessionStorage.getItem(`payment-status-uncertain:${orderId}`) === "true"
      );
    } catch {
      setIsPaymentStatusUncertain(false);
    } finally {
      setHasLoadedPaymentAttemptState(true);
    }
  }, [orderId]);

  useEffect(() => {
    if (!authLoading && isAuthenticated && orderId && orderId !== "undefined") {
      fetchOrder(orderId);
    }
  }, [authLoading, isAuthenticated, fetchOrder, orderId]);

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.hash === "#tracking") {
      const timer = setTimeout(() => {
        const el = document.getElementById("tracking");
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [orderId]);

  if (authLoading) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3 px-6 text-center">
        <Loader2 className="w-7 h-7 animate-spin text-on-surface-variant" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <SignInRequiredState
        context="order-detail"
        redirectPath={`/account/orders/${orderId}`}
      />
    );
  }

  if (isLoading) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3 px-6 text-center">
        <Loader2 className="w-7 h-7 animate-spin text-on-surface-variant" />
        <p className="font-sans text-xs uppercase tracking-[0.08em] text-on-surface-variant font-bold">
          Loading order details…
        </p>
      </div>
    );
  }

  // UX-B1: Show a proper 404 / not found state when the order fetch 404s
  if (!currentOrder) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center gap-4 px-6 text-center">
        <Package className="w-12 h-12 text-on-surface-variant/60" />
        <h2 className="text-xl font-bold font-headline-sm text-on-surface">Order Not Found</h2>
        <p className="text-sm text-on-surface-variant max-w-md">
          The order you are looking for does not exist or you do not have permission to view it.
        </p>
        <Link
          href="/account/orders"
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary text-on-primary font-bold text-xs uppercase tracking-wider hover:opacity-90 transition-opacity"
        >
          <ChevronLeft className="w-4 h-4" />
          Back to Orders
        </Link>
      </div>
    );
  }

  const order = currentOrder;
  const updatePaymentStatusUncertainty = (uncertain: boolean) => {
    setIsPaymentStatusUncertain(uncertain);
    try {
      if (uncertain) {
        window.sessionStorage.setItem(`payment-status-uncertain:${orderId}`, "true");
      } else {
        window.sessionStorage.removeItem(`payment-status-uncertain:${orderId}`);
      }
    } catch {
      // Payment status remains protected by component state when storage is unavailable.
    }
  };

  const refreshPaymentStatus = async () => {
    try {
      await fetchOrder(orderId);
      const { currentOrder: refreshedOrder, error } = useOrderStore.getState();
      if (
        !error &&
        refreshedOrder?._id === order._id &&
        ["PAID", "REFUNDED"].includes(refreshedOrder.paymentStatus)
      ) {
        updatePaymentStatusUncertainty(false);
      }
    } catch {
      // Keep payment retry blocked until an authoritative status refresh succeeds.
    }
  };

  const handleCheckPaymentStatus = async () => {
    setIsCheckingPaymentStatus(true);
    try {
      await refreshPaymentStatus();
    } finally {
      setIsCheckingPaymentStatus(false);
    }
  };

  const canDownloadInvoice =
    ['PAID', 'REFUNDED'].includes(order.paymentStatus) ||
    ['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'].includes(order.status);

  const handleRetryPayment = async () => {
    try {
      setIsRetrying(true);
      
      const res = await api.post('/payments/create-order', { orderId: order._id });
      const rpData = res.data.data;

      const options = {
        key: rpData.keyId,
        amount: rpData.amount,
        currency: rpData.currency,
        name: rpData.name,
        description: rpData.description,
        order_id: rpData.razorpayOrderId,
        handler: async function (response: any) {
          updatePaymentStatusUncertainty(true);
          try {
            const verifyRes = await api.post('/payments/verify', {
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_order_id: response.razorpay_order_id,
              razorpay_signature: response.razorpay_signature
            });
            const verifyBody = verifyRes.data;
            await refreshPaymentStatus();
            if (verifyBody?.data?.orderCancelled) {
              toast.warning("We couldn't confirm your order because an item is no longer in stock. Your payment will be refunded automatically.");
            }
          } catch (verifyError) {
            console.error('Verification failed', verifyError);
            await refreshPaymentStatus();
          } finally {
            setIsRetrying(false);
          }
        },
        modal: {
          ondismiss: function () {
            setIsRetrying(false);
          }
        },
        theme: { color: "#0F172A" }
      };

      const rzp = new (window as any).Razorpay(options);
      
      rzp.on('payment.failed', function (response: any) {
        console.error(response.error);
        toast.error(`Payment failed: ${response.error.description}`);
        setIsRetrying(false);
        updatePaymentStatusUncertainty(false);
        void fetchOrder(orderId);
      });

      rzp.open();
    } catch (error: any) {
      console.error(error);
      updatePaymentStatusUncertainty(true);
      setIsRetrying(false);
      void refreshPaymentStatus();
    }
  };

  const handleOpenCancelModal = (preselectedItemId?: string) => {
    setCancelError("");
    const initialMap: Record<string, number> = {};
    order.items.forEach((it: any) => {
      const remaining = it.quantity - (it.cancelledQuantity || 0);
      if (remaining > 0) {
        if (preselectedItemId && it._id === preselectedItemId) {
          initialMap[it._id] = remaining;
        } else {
          initialMap[it._id] = 0;
        }
      }
    });

    setCancelMode("ITEMS");
    setSelectedItemQuantities(initialMap);
    setIsCancelModalOpen(true);
  };

  const calculateEstimatedRefund = () => {
    if (cancelMode === "ENTIRE") {
      return order.total;
    }
    const discountRatio = order.subtotal > 0 ? ((order.discount || 0) / order.subtotal) : 0;
    let est = 0;
    for (const item of order.items) {
      if (!item._id) continue;
      const q = selectedItemQuantities[item._id] || 0;
      if (q > 0) {
        const unitPrice = (item.lineTotal / (item.quantity || 1)) * (1 - discountRatio);
        est += Math.round(q * unitPrice);
      }
    }
    return est;
  };

  const isAllItemsSelected = () => {
    return order.items.every((item: OrderItemSnapshot) => {
      const remaining = item.quantity - (item.cancelledQuantity || 0);
      if (remaining <= 0) return true;
      const selected = (item._id && selectedItemQuantities[item._id]) || 0;
      return selected >= remaining;
    });
  };

  const calculateRemainingEligibleSubtotal = () => {
    let remainingSubtotal = 0;
    for (const item of order.items) {
      const willCancel = (item._id && selectedItemQuantities[item._id]) || 0;
      const remaining = Math.max(0, item.quantity - (item.cancelledQuantity || 0) - willCancel);
      const unitPrice = (item.lineTotal || 0) / (item.quantity || 1);
      remainingSubtotal += remaining * unitPrice;
    }
    const initialSubtotal = order.initialSubtotal || order.subtotal || 0;
    const initialDiscount = order.initialDiscount || order.discount || 0;
    const discountRatio = initialSubtotal > 0 ? (initialDiscount / initialSubtotal) : 0;
    return Math.max(0, remainingSubtotal * (1 - discountRatio));
  };

  const freeShippingThreshold =
    typeof (order as { freeShippingThresholdSnapshot?: number }).freeShippingThresholdSnapshot === "number"
      ? (order as { freeShippingThresholdSnapshot?: number }).freeShippingThresholdSnapshot!
      : liveFreeShippingThreshold;

  const isBelowThresholdBlocked = () => {
    if (cancelMode === "ENTIRE" || isAllItemsSelected()) {
      return false;
    }
    const hadFreeShipping = order.shipping === 0 || !order.shipping;
    const initialEligible = (order.initialSubtotal || order.subtotal || 0) - (order.initialDiscount || order.discount || 0);
    if (!hadFreeShipping || initialEligible < freeShippingThreshold) {
      return false;
    }
    const hasStandaloneFreeDelivery = order.items.some((item: OrderItemSnapshot) => {
      const remaining = Math.max(0, item.quantity - (item.cancelledQuantity || 0) - ((item._id && selectedItemQuantities[item._id]) || 0));
      return remaining > 0 && Boolean(item.freeDelivery);
    });
    if (hasStandaloneFreeDelivery) {
      return false;
    }
    const remainingEligible = calculateRemainingEligibleSubtotal();
    return freeShippingThreshold > 0 && remainingEligible > 0 && remainingEligible < freeShippingThreshold;
  };

  const handleSubmitCancellation = async () => {
    setIsCancelling(true);
    setCancelError("");
    try {
      if (cancelMode === "ENTIRE") {
        await api.post(`/orders/${order._id}/cancel`, { reason: cancelReason });
      } else {
        const itemsToCancel = Object.entries(selectedItemQuantities)
          .filter(([_, qty]) => qty > 0)
          .map(([itemId, quantity]) => ({ itemId, quantity }));

        if (itemsToCancel.length === 0) {
          setCancelError("Please select at least one item with a quantity greater than 0 to cancel.");
          setIsCancelling(false);
          return;
        }

        await api.post(`/orders/${order._id}/cancel-items`, {
          items: itemsToCancel,
          reason: cancelReason,
        });
      }
      setIsCancelModalOpen(false);
      await fetchOrder(orderId);
    } catch (err: any) {
      setCancelError(err.response?.data?.message || "Failed to cancel order / items.");
    } finally {
      setIsCancelling(false);
    }
  };

  const isHandedOff = order.shipment && ['PICKED_UP', 'SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED'].includes(order.shipment.status);
  const isCancelledOrExpired = order.status === 'CANCELLED' || order.status === 'EXPIRED';
  const isCancellable = !['SHIPPED', 'DELIVERED', 'CANCELLED', 'EXPIRED'].includes(order.status) && !isHandedOff;
  const canShareTracking = !isCancelledOrExpired && order.status !== 'PENDING';
  const orderPresentation = getCustomerOrderPresentation(order);

  const handleDownloadInvoice = async () => {
    setIsDownloadingInvoice(true);
    setInvoiceFeedback(null);
    const result = await downloadOrViewInvoicePdf(order._id, `Invoice-${order.orderNumber}.pdf`);
    if (!result.success) {
      setInvoiceFeedback({
        type: "error",
        text: result.error || "Could not download tax invoice. Please try again.",
      });
    } else {
      setInvoiceFeedback({
        type: "success",
        text: `Tax invoice downloaded (Invoice-${order.orderNumber}.pdf).`,
      });
    }
    setIsDownloadingInvoice(false);
  };

  return (
    <>
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="lazyOnload" />
      <div className="flex-grow flex flex-col w-full max-w-4xl mx-auto">
      <div className="mb-5 sm:mb-6 flex items-center justify-between gap-2">
        <button 
          onClick={() => router.push('/account/orders')}
          className="flex items-center gap-1 -ml-1 px-1 min-h-[44px] text-sm sm:text-base text-on-surface-variant hover:text-primary transition-colors"
        >
          <ChevronLeft className="w-4 h-4 shrink-0" />
          <span>Back to Orders</span>
        </button>

        {/* Support Shortcut */}
        <Link
          href={`/support?orderId=${order._id}`}
          className="px-3 sm:px-4 min-h-[44px] bg-surface-container-high border border-outline-variant/30 text-on-surface rounded-xl font-sans text-xs font-bold hover:bg-surface-variant transition-colors flex items-center gap-1.5 shrink-0"
        >
          <CircleHelp className="w-4 h-4" />
          <span className="sm:hidden">Help</span>
          <span className="hidden sm:inline">Need Help with Order?</span>
        </Link>
      </div>

      <div className="flex flex-col gap-4 mb-6 sm:mb-8 pb-5 sm:pb-6 border-b border-outline-variant/20">
        <div className="min-w-0">
          <h1 className="font-headline-lg text-[26px] leading-tight sm:text-headline-lg font-bold text-on-surface mb-1.5">
            Order Details
          </h1>
          <p className="font-body-md text-sm sm:text-body-md text-on-surface-variant flex flex-col sm:flex-row sm:items-center sm:gap-1.5">
            <span className="font-mono text-[13px] sm:text-sm font-semibold text-on-surface break-all">
              #{order.orderNumber}
            </span>
            <span className="hidden sm:inline text-outline">•</span>
            <span>Placed on {new Date(order.createdAt).toLocaleDateString()}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {getOrderStatusBadges(order).map((badge) => (
            <span
              key={badge.key}
              className={`px-2.5 py-1 rounded-full text-[10px] sm:text-xs font-bold uppercase tracking-wider border ${ORDER_STATUS_TONE_CLASSES[badge.tone]}`}
            >
              {badge.label}
            </span>
          ))}
        </div>

        <div className="space-y-2 sm:space-y-0 sm:flex sm:flex-wrap sm:items-center sm:gap-3">
          {(canDownloadInvoice || canShareTracking) && (
            <div className="grid grid-cols-2 gap-2 sm:flex sm:gap-3">
              {/* Download Tax Invoice CTA */}
              {canDownloadInvoice ? (
                <button
                  type="button"
                  disabled={isDownloadingInvoice}
                  onClick={handleDownloadInvoice}
                  className={`min-w-0 min-h-[44px] px-3 sm:px-4 py-2 bg-on-surface border border-on-secondary-fixed-variant text-white rounded-md font-sans text-xs font-bold hover:bg-secondary transition-colors flex items-center justify-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-60 ${
                    canShareTracking ? '' : 'col-span-2'
                  }`}
                >
                  {isDownloadingInvoice ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span className="truncate">{isDownloadingInvoice ? "PREPARING PDF..." : "TAX INVOICE"}</span>
                </button>
              ) : null}
              {/* Share Tracking Link CTA */}
              {canShareTracking ? (
                <button
                  type="button"
                  onClick={() => setIsShareModalOpen(true)}
                  className={`min-w-0 min-h-[44px] px-3 sm:px-4 py-2 bg-surface-container border border-outline-variant/60 text-on-surface rounded-md font-sans text-xs font-bold hover:bg-surface-container-high transition-colors flex items-center justify-center gap-1.5 shadow-sm active:scale-95 ${
                    canDownloadInvoice ? '' : 'col-span-2'
                  }`}
                >
                  <Share2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">SHARE TRACKING</span>
                </button>
              ) : null}
            </div>
          )}
          {isCancellable && (
            <button
              onClick={() => handleOpenCancelModal()}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2 bg-red-50 text-red-700 border border-red-200 rounded-xl font-sans text-xs font-bold hover:bg-red-100 transition-colors"
            >
              Cancel Items / Order
            </button>
          )}
        </div>
        {invoiceFeedback && (
          <div
            role={invoiceFeedback.type === "error" ? "alert" : "status"}
            className={`p-3 rounded-lg text-xs font-sans border ${
              invoiceFeedback.type === "error"
                ? "bg-red-50 text-red-700 border-red-200"
                : "bg-emerald-50 text-emerald-800 border-emerald-200"
            }`}
          >
            {invoiceFeedback.text}
          </div>
        )}
      </div>

      <div className="space-y-8 sm:space-y-12">
        {/* Order Lifecycle Timeline */}
        {isCancelledOrExpired ? (
          <section className="bg-red-50/70 dark:bg-red-950/20 p-4 sm:p-6 rounded-xl border border-red-200/80 dark:border-red-900/40">
            <div className="flex items-start gap-3">
              <XCircle className="w-6 h-6 text-red-600 shrink-0" />
              <div className="space-y-1">
                <h2 className="font-headline-sm text-base font-bold text-red-800 dark:text-red-300">
                  {order.status === 'EXPIRED' ? 'Order Expired' : 'Order Cancelled'}
                </h2>
                <p className="text-xs sm:text-sm text-red-700/90 dark:text-red-300/90 leading-relaxed">
                  {order.status === 'EXPIRED'
                    ? 'This order expired before payment was completed and was never dispatched.'
                    : (order.paymentStatus === 'REFUNDED' || (order.refunds && order.refunds.some((r: any) => String(r.status).toUpperCase() === 'PROCESSED')))
                    ? 'This order was cancelled before shipment and the refund has been processed to your original payment method (typically reflects within 5-7 business days).'
                    : (order.paymentStatus === 'PAID' || (order.refunds && order.refunds.some((r: any) => ['PENDING', 'PROCESSING'].includes(String(r.status).toUpperCase()))))
                    ? ((order.refunds && order.refunds.some((r: any) => r.refundMode === 'OFFLINE_MANUAL' && String(r.status).toUpperCase() === 'PENDING')) ||
                      ['UPI', 'BANK_TRANSFER', 'CASH'].includes(String((order as any).paymentMethod || '').toUpperCase()))
                      ? 'This order was cancelled. Your offline refund is pending and will be paid manually by our team (UPI, bank transfer, or cash) — you will be updated once it is paid.'
                      : 'This order was cancelled and your payment is being refunded to your original payment method (typically reflects within 5-7 business days).'
                    : 'This order was cancelled and will not be shipped.'}
                </p>
              </div>
            </div>
          </section>
        ) : (
        <section id="tracking" className="bg-surface-container-lowest p-4 sm:p-6 rounded-xl border border-outline-variant/20 relative">
          <div className="flex items-center justify-between pb-3.5 border-b border-outline-variant/20 mb-2">
            <div>
              <span className="font-sans text-xs uppercase tracking-wider text-on-surface-variant font-bold block">
                Order Tracking
              </span>
              <h2 className="font-headline-sm text-base sm:text-lg font-bold text-on-surface">
                Delivery Lifecycle
              </h2>
            </div>
            {canShareTracking && (
              <button
                type="button"
                onClick={() => setIsShareModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container border border-outline-variant/60 hover:bg-surface-container-high text-on-surface font-sans text-xs font-bold uppercase transition-colors shrink-0 shadow-sm"
              >
                <Share2 className="w-3.5 h-3.5 text-brand" />
                <span className="hidden sm:inline">Share Tracking</span>
                <span className="sm:hidden">Share</span>
              </button>
            )}
          </div>

          <div className="relative flex justify-between items-start gap-1 sm:gap-2 px-0 sm:px-4 py-5 sm:py-8">
            <div className="absolute top-[38px] sm:top-[52px] left-0 w-full h-[2px] bg-outline-variant/30 -translate-y-1/2 z-0"></div>
            
            {/* Progress bar based on status */}
            <div className={`absolute top-[38px] sm:top-[52px] left-0 h-[2px] bg-primary -translate-y-1/2 z-10 ${
              order.status === 'PENDING' || order.status === 'CONFIRMED' ? 'w-0' :
              order.status === 'PROCESSING' ? 'w-1/3' :
              order.status === 'SHIPPED' ? 'w-2/3' :
              order.status === 'DELIVERED' ? 'w-full' : 'w-0'
            }`}></div>
            
            <div className={`relative z-20 flex flex-col items-center gap-2 min-w-0 ${order.status === 'PENDING' ? 'opacity-50' : ''}`}>
              <div className={`w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center border-2 ${['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'].includes(order.status) ? 'bg-primary border-primary text-on-primary' : 'bg-surface-container border-outline-variant text-on-surface-variant'}`}>
                <CheckCircle2 className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
              <span className="font-sans text-xs leading-tight text-on-surface text-center">Confirmed</span>
            </div>
            
            <div className={`relative z-20 flex flex-col items-center gap-2 min-w-0 ${['PENDING', 'CONFIRMED'].includes(order.status) ? 'opacity-50' : ''}`}>
              <div className={`w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center border-2 ${['PROCESSING', 'SHIPPED', 'DELIVERED'].includes(order.status) ? 'bg-primary border-primary text-on-primary' : 'bg-surface-container border-outline-variant text-on-surface-variant'}`}>
                <Package className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
              <span className="font-sans text-xs leading-tight text-center">Processing</span>
            </div>
            
            <div className={`relative z-20 flex flex-col items-center gap-2 min-w-0 ${['PENDING', 'CONFIRMED', 'PROCESSING'].includes(order.status) ? 'opacity-50' : ''}`}>
              <div className={`w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center border-2 ${['SHIPPED', 'DELIVERED'].includes(order.status) ? 'bg-primary border-primary text-on-primary' : 'bg-surface-container border-outline-variant text-on-surface-variant'}`}>
                <Truck className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
              <span className="font-sans text-xs leading-tight text-center">Shipped</span>
            </div>
            
            <div className={`relative z-20 flex flex-col items-center gap-2 min-w-0 ${order.status !== 'DELIVERED' ? 'opacity-50' : ''}`}>
              <div className={`w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center border-2 ${order.status === 'DELIVERED' ? 'bg-primary border-primary text-on-primary' : 'bg-surface-container border-outline-variant text-on-surface-variant'}`}>
                <Home className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
              <span className="font-sans text-xs leading-tight text-center">Delivered</span>
            </div>
          </div>
          
          {order.shipment ? (
            <div className="mt-4 sm:mt-6 pt-4 sm:pt-6 border-t border-outline-variant/20 space-y-4">
              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-3 sm:gap-4 bg-surface-container/50 p-3.5 sm:p-4 rounded-xl">
                <div className="min-w-0">
                  <span className="text-[10px] sm:text-xs uppercase tracking-wider text-on-surface-variant font-bold block mb-1">Carrier &amp; AWB</span>
                  <span className="font-semibold text-sm sm:text-base text-on-surface break-words">{order.shipment.carrier} — <span className="font-mono text-primary break-all">{order.shipment.awbNumber || order.shipment.trackingNumber}</span></span>
                </div>
                <div>
                  <span className="text-[10px] sm:text-xs uppercase tracking-wider text-on-surface-variant font-bold block mb-1">Live Status</span>
                  <span className={`inline-block px-3 py-1 rounded-full text-[10px] sm:text-xs font-bold ${
                    order.shipment.status === 'DELIVERED' ? 'bg-green-100 text-green-700' :
                    order.shipment.status === 'CANCELLED' ? 'bg-red-100 text-red-700' :
                    'bg-blue-100 text-blue-700'
                  }`}>
                    {order.shipment.status.replace(/_/g, ' ')}
                  </span>
                </div>
                {order.shipment.trackingUrl && (
                  <div className="w-full sm:w-auto">
                    <a href={order.shipment.trackingUrl} target="_blank" rel="noopener noreferrer" className="w-full sm:w-auto min-h-[44px] flex items-center justify-center px-4 py-2 bg-primary text-on-primary rounded-lg text-xs font-bold hover:bg-primary/90 transition-colors">
                      Track Package ↗
                    </a>
                  </div>
                )}
              </div>

              {order.shipment.trackingHistory && order.shipment.trackingHistory.length > 0 && (() => {
                const sortedHistory = sortTrackingHistoryNewestFirst<any>(order.shipment.trackingHistory);
                const groupedHistory = groupTrackingEventsByIstDate(sortedHistory);
                return (
                  <div className="space-y-3 pt-2">
                    <h4 className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-on-surface-variant">
                      Tracking History ({sortedHistory.length})
                    </h4>
                    <div className="space-y-4 max-h-72 overflow-y-auto pr-1">
                      {groupedHistory.map((group) => (
                        <div key={group.dateLabel}>
                          <p className="font-sans text-xs font-bold uppercase tracking-wider text-on-surface-variant">
                            {group.dateLabel}
                          </p>
                          <ol className="mt-2 space-y-3 border-l-2 border-outline-variant/30 pl-3 sm:pl-4 ml-1.5 text-xs">
                            {group.items.map(({ event: evt, index }) => {
                              const isLatest = index === 0;
                              const visual = getTrackingEventStatusVisual(evt.status);
                              const istTimestamp = formatTrackingIstDateTime(evt.timestamp);
                              return (
                                <li
                                  key={evt.providerEventId || `${evt.status}-${index}`}
                                  className="relative"
                                >
                                  <span
                                    className={`absolute rounded-full ${visual.dotClass} ${
                                      isLatest
                                        ? "-left-[19px] sm:-left-[23px] top-1.5 w-3 h-3"
                                        : "-left-[17px] sm:-left-[21px] top-1 w-2 h-2"
                                    }`}
                                  />
                                  <div
                                    className={
                                      isLatest
                                        ? "bg-surface-container-low rounded-lg px-2.5 py-1.5 -mx-2"
                                        : undefined
                                    }
                                  >
                                    <div className="font-bold flex flex-wrap items-center gap-1.5">
                                      <span className={visual.textClass}>
                                        {String(evt.status || "").replace(/_/g, " ")}
                                      </span>
                                      {isLatest && (
                                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-primary text-on-primary font-sans text-xs font-bold uppercase tracking-wider leading-none">
                                          Latest
                                        </span>
                                      )}
                                      {evt.location && (
                                        <span className="text-on-surface-variant font-normal">
                                          ({evt.location})
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-on-surface-variant mt-0.5 leading-relaxed">
                                      {evt.description}
                                    </p>
                                    {istTimestamp && (
                                      <span className="text-xs font-sans text-outline tabular-nums">
                                        {istTimestamp} IST
                                      </span>
                                    )}
                                  </div>
                                </li>
                              );
                            })}
                          </ol>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}
            </div>
          ) : (
            <div className="mt-4 sm:mt-6 pt-4 sm:pt-6 border-t border-outline-variant/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-surface-container/40 p-3.5 sm:p-4 rounded-xl">
              <div className="flex items-start sm:items-center gap-3">
                <div className="w-8 h-8 rounded-full bg-brand/10 text-brand flex items-center justify-center shrink-0">
                  <Truck className="w-4 h-4" />
                </div>
                <div>
                  <span className="text-[10px] sm:text-xs uppercase tracking-wider text-on-surface-variant font-bold block">
                    Courier &amp; Tracking Details
                  </span>
                  <p className="font-semibold text-xs sm:text-sm text-on-surface mt-0.5">
                    Tracking will appear here once your order ships
                  </p>
                  <p className="text-[11px] sm:text-xs text-on-surface-variant mt-0.5">
                    Your package is being prepared with care. Logistics partner, waybill (AWB), and live checkpoint tracking will update automatically as soon as courier handoff completes.
                  </p>
                </div>
              </div>
            </div>
          )}
        </section>
        )}

        {order.refunds && order.refunds.length > 0 && (
          <section className="bg-red-50 p-4 sm:p-6 rounded-xl border border-red-200">
            <h2 className="font-title-lg text-lg sm:text-title-lg font-bold text-red-900 mb-4 flex items-center gap-2">
              Refund Information
            </h2>
            <div className="space-y-3 sm:space-y-4">
              {order.refunds.map((refund: any) => (
                <div key={refund._id} className="bg-white p-3.5 sm:p-4 rounded-lg shadow-sm border border-red-100 flex flex-col md:flex-row md:items-center justify-between gap-2 md:gap-4">
                  <div className="min-w-0">
                    <div className="font-bold text-lg text-on-surface tabular-nums">₹{refund.amount.toLocaleString()}</div>
                    <div className="text-xs sm:text-sm text-on-surface-variant mt-1">Status: <span className={`font-semibold ${refund.status === 'PROCESSED' ? 'text-green-600' : refund.status === 'FAILED' ? 'text-red-600' : 'text-orange-600'}`}>{refund.status}</span></div>
                    {refund.reason && <div className="text-xs sm:text-sm text-on-surface-variant mt-1 italic">"{refund.reason}"</div>}
                  </div>
                  <div className="text-[11px] sm:text-sm text-on-surface-variant text-left md:text-right shrink-0">
                    <div>Requested on {new Date(refund.createdAt).toLocaleDateString()}</div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {order.returns && order.returns.length > 0 && (
          <section className="bg-surface-container-lowest p-4 sm:p-6 rounded-xl border border-outline-variant/20">
            <h2 className="font-title-lg text-lg sm:text-title-lg font-bold text-on-surface mb-4 flex items-center gap-2">
              Returns &amp; Exchanges ({order.returns.length})
            </h2>
            <div className="space-y-3 sm:space-y-4">
              {order.returns.map((r: any) => (
                <div key={r._id} className="bg-surface p-3.5 sm:p-4 rounded-lg shadow-sm border border-outline-variant/30">
                  <div className="flex justify-between items-start gap-3 mb-2">
                    <div className="min-w-0">
                      <span className="font-bold">
                        {r.requestType === "EXCHANGE" ? "Direct Exchange Request" : "Return & Refund Request"}
                      </span>
                      <div className="text-[11px] sm:text-xs text-on-surface-variant mt-1">
                        Requested on {new Date(r.createdAt).toLocaleDateString()}
                      </div>
                    </div>
                    <div className="text-right shrink-0 max-w-[55%]">
                      <span className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] sm:text-xs font-bold border break-words ${
                        ['REQUESTED', 'INSPECTING'].includes(r.status) ? 'bg-amber-50 text-amber-800 border-amber-200' :
                        r.status === 'APPROVED' ? 'bg-blue-50 text-blue-800 border-blue-200' :
                        r.status === 'RECEIVED' ? 'bg-purple-50 text-purple-800 border-purple-200' :
                        ['ACCEPTED', 'COMPLETED'].includes(r.status) ? 'bg-emerald-50 text-emerald-800 border-emerald-200' :
                        'bg-red-50 text-red-800 border-red-200'
                      }`}>
                        {r.status}
                      </span>
                    </div>
                  </div>
                  {r.exchangeOrderId && (
                    <div className="my-2.5 p-2.5 bg-emerald-50 rounded-lg border border-emerald-200 text-xs flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-emerald-900">
                        Replacement order created: #{r.exchangeOrderNumber}
                      </span>
                      <Link
                        href={`/account/orders/${r.exchangeOrderId}`}
                        className="font-bold text-emerald-800 hover:underline"
                      >
                        Track replacement order →
                      </Link>
                    </div>
                  )}
                  {r.returnAwbNumber && (
                    <div className="my-2.5 p-2 bg-surface-container-low rounded-lg border border-outline-variant/20 text-xs font-sans flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Truck className="w-4 h-4 text-primary" />
                        <span className="font-semibold text-on-surface">{r.returnCarrier || "Reverse Courier"}:</span>
                        <span className="font-bold text-primary select-all">{r.returnAwbNumber}</span>
                      </div>
                      <span className="text-[10px] text-on-surface-variant font-medium">Doorstep Pickup Scheduled</span>
                    </div>
                  )}
                  <div className="mt-3 text-xs sm:text-sm space-y-2">
                    {r.items.map((item: any, idx: number) => {
                      const matchedItem = order.items.find(
                        (oi: any) => oi.variantId?.toString() === item.variantId?.toString()
                      );
                      const itemName = matchedItem?.productName || "Item";
                      const itemVariant = matchedItem 
                        ? `Size: ${matchedItem.selectedSize}, Color: ${matchedItem.selectedColor}`
                        : `Variant: ${item.variantId.substring(0, 8)}...`;

                      return (
                        <div key={idx} className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-3 border-b border-outline-variant/10 pb-2 last:border-0 last:pb-0">
                          <div>
                            <p className="font-semibold text-on-surface">{itemName}</p>
                            <p className="text-xs text-on-surface-variant font-sans">{itemVariant} • Qty: {item.quantity}</p>
                            {r.requestType === "EXCHANGE" && (item.exchangeSize || item.exchangeColor) && (
                              <p className="text-[11px] text-primary font-semibold mt-0.5">
                                Replacing with: Size {item.exchangeSize || "—"} {item.exchangeColor ? `· ${item.exchangeColor}` : ""}
                              </p>
                            )}
                          </div>
                          <span className="text-xs text-on-surface-variant shrink-0 font-medium">Reason: {item.reason}</span>
                        </div>
                      );
                    })}
                  </div>
                  {r.status === 'REQUESTED' && (
                    <div className="mt-3 flex justify-end">
                      <button 
                        onClick={async () => {
                          const confirmed = await appConfirm({
                            title: "Cancel Return Request",
                            description: "Are you sure you want to cancel this return request?",
                            confirmLabel: "Cancel Return",
                            variant: "danger",
                          });
                          if (!confirmed) return;
                          try {
                            await api.post(`/orders/${orderId}/returns/${r._id}/cancel`);
                            toast.success("Return request cancelled");
                            fetchOrder(orderId);
                          } catch (err: any) {
                            toast.error(err.response?.data?.message || 'Failed to cancel return');
                          }
                        }}
                        className="text-xs text-red-600 hover:underline font-semibold min-h-[40px] px-1"
                      >
                        Cancel Return
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6">
          {/* Order Items */}
          <section className="md:col-span-2 bg-surface-container-lowest border border-outline-variant/20 rounded-xl overflow-hidden">
            <div className="px-4 sm:px-6 py-4 border-b border-outline-variant/10 bg-surface-container-lowest">
              <h2 className="font-headline-sm text-lg sm:text-headline-sm text-on-surface">Order Items</h2>
            </div>
            <div className="p-4 sm:p-6 space-y-5 sm:space-y-6">
              {order.items.map((item, idx) => (
                <div key={idx} className="flex flex-col gap-3 sm:gap-4 pb-5 sm:pb-6 border-b border-outline-variant/20 last:border-0 last:pb-0">
                  <div className="flex gap-3 sm:gap-6 items-start">
                    <Link
                      href={`/shop/${item.productSlug || item.productId}`}
                      className="w-20 h-28 sm:w-24 sm:h-32 bg-surface-container shrink-0 rounded-lg overflow-hidden border border-outline-variant/10 relative block hover:border-on-surface/40 transition-colors"
                      aria-label={`View ${item.productName}`}
                    >
                      <Image src={item.isCustomized ? (item.customizationSnapshot?.previewImage || '/placeholder.png') : (item.productImage || '/placeholder.png')} alt={item.productName} fill className="object-cover" />
                    </Link>
                    <div className="flex-grow flex flex-col justify-between py-0.5 sm:py-1 min-h-0 sm:min-h-[8rem] min-w-0">
                      <div>
                        <Link
                          href={`/shop/${item.productSlug || item.productId}`}
                          className="font-headline-sm text-base sm:text-headline-sm leading-snug text-on-surface mb-1.5 inline-block hover:text-brand hover:underline transition-colors"
                        >
                          {item.productName} {item.isCustomized && "(Custom)"}
                        </Link>
                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-on-surface-variant font-body-sm text-xs sm:text-body-sm">
                          {item.isCustomized && item.customConfigurations ? (
                            <div className="flex flex-col gap-2 w-full">
                              {item.customConfigurations.map((config: any, cidx: number) => (
                                <div key={cidx} className="flex flex-col text-xs bg-surface-container-low p-2 rounded">
                                  <span className="font-bold">Color: {config.color}</span>
                                  <span className="break-words">Sizes: {config.sizeDistribution?.map((d: any) => `${d.size}(${d.quantity})`).join(', ')}</span>
                                  <div className="mt-1 flex flex-wrap gap-2 font-sans text-xs">
                                    <span className="bg-surface-container-high px-1 py-0.5 rounded text-on-surface-variant">Purchased: v{config.purchasedDesignVersion || 1}</span>
                                    {config.approvedDesignVersion && (
                                      <span className="bg-green-100 px-1 py-0.5 rounded text-green-700 font-bold">Approved: v{config.approvedDesignVersion}</span>
                                    )}
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <>
                              <span>Size: <strong className="text-on-surface">{item.selectedSize}</strong></span>
                              <span>Color: <strong className="text-on-surface">{item.selectedColor}</strong></span>
                              <span>Qty: <strong className="text-on-surface">{item.quantity}</strong></span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="mt-2 flex flex-wrap items-end justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-3">
                          <span className="font-sans text-xs text-on-surface-variant">Unit: <span className="font-sans">₹{item.unitPrice}</span></span>
                          {order.status === "DELIVERED" && (item.cancelledQuantity || 0) < item.quantity && (
                            <Link
                              href="/account/reviews"
                              className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline"
                            >
                              Write a review &rarr;
                            </Link>
                          )}
                        </div>
                        <div className="text-right">
                          <span className={`font-price-lg text-base sm:text-lg font-bold ${(item.cancelledQuantity || 0) >= item.quantity ? 'line-through text-outline' : 'text-on-surface'}`}>
                            ₹{item.lineTotal}
                          </span>
                          {item.cancelledQuantity && item.cancelledQuantity > 0 ? (
                            <div className="mt-1 flex flex-col items-end gap-0.5">
                              <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                                item.cancelledQuantity >= item.quantity
                                  ? 'bg-red-100 text-red-700 border border-red-200'
                                  : 'bg-amber-100 text-amber-800 border border-amber-200'
                              }`}>
                                {item.cancelledQuantity >= item.quantity ? 'Cancelled' : `Cancelled: ${item.cancelledQuantity} of ${item.quantity}`}
                              </span>
                              {item.cancelledValue ? (
                                <span className="text-xs text-red-600 font-sans">Refunded: ₹{item.cancelledValue}</span>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </div>

                      {isCancellable && (item.quantity - (item.cancelledQuantity || 0) > 0) && (
                        <div className="mt-1 sm:mt-3 flex justify-end">
                          <button
                            type="button"
                            onClick={() => handleOpenCancelModal(item._id)}
                            className="text-xs text-red-600 hover:text-red-800 font-semibold hover:underline inline-flex items-center gap-1 transition-colors min-h-[40px] px-1"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Cancel this item
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {(item.isCustomized || item.customDesignId || item.designFiles?.length || item.customizationNotes) && (
                    <CustomerMockupReview orderId={order._id} item={item} onRefresh={() => fetchOrder(orderId)} />
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* Right Column details */}
          <div className="flex flex-col gap-6">
            <section className="bg-surface-container-lowest border border-outline-variant/20 rounded-xl overflow-hidden flex flex-col">
              <div className="px-4 sm:px-6 py-4 border-b border-outline-variant/10 bg-surface-container-lowest">
                <h2 className="font-headline-sm text-lg sm:text-headline-sm text-on-surface">Order Summary</h2>
              </div>
              <div className="p-4 sm:p-6 flex-grow flex flex-col space-y-4 font-body-md text-sm sm:text-body-md text-on-surface">
                <div className="flex justify-between gap-3">
                  <span className="text-on-surface-variant">Subtotal</span>
                  <span className="font-sans shrink-0">₹{order.subtotal}</span>
                </div>
                <div className="flex justify-between gap-3 text-secondary">
                  <span>Discount</span>
                  <span className="font-sans shrink-0">- ₹{order.discount}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-on-surface-variant">Shipping</span>
                  <span className="font-sans shrink-0">{order.shipping === 0 ? 'Free' : `₹${order.shipping}`}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-on-surface-variant">Tax</span>
                  <span className="font-sans shrink-0">₹{order.tax}</span>
                </div>
                {order.partiallyCancelled ? (
                  <div className="pt-3 mt-auto border-t border-outline-variant/20 space-y-2">
                    <div className="flex justify-between gap-3 text-xs text-on-surface-variant">
                      <span>Original Total Paid</span>
                      <span className="font-sans shrink-0">₹{order.initialTotal ?? order.total}</span>
                    </div>
                    <div className="flex justify-between gap-3 text-xs text-red-600 font-semibold">
                      <span>Cancelled / Refund</span>
                      <span className="font-sans shrink-0">- ₹{Math.max(0, (order.initialTotal ?? order.total) - order.total)}</span>
                    </div>
                    <div className="flex justify-between items-center gap-3 pt-2 border-t border-outline-variant/10">
                      <span className="font-headline-sm text-sm sm:text-headline-sm">Active Order Total</span>
                      <span className="font-price-lg text-price-lg text-primary text-lg sm:text-xl font-bold shrink-0">₹{order.total}</span>
                    </div>
                  </div>
                ) : (
                  <div className="pt-4 mt-auto border-t border-outline-variant/20 flex justify-between items-center gap-3">
                    <span className="font-headline-sm text-sm sm:text-headline-sm">
                      {orderPresentation.isPaid ? 'Total Paid' : 'Order Total'}
                    </span>
                    <span className="font-price-lg text-price-lg text-primary text-lg sm:text-xl font-bold shrink-0 tabular-nums">₹{order.total}</span>
                  </div>
                )}
                {isPaymentStatusUncertain && (
                  <div
                    role="status"
                    className="w-full mt-4 p-3 rounded-lg border border-outline-variant/40 bg-surface-container-low text-sm text-on-surface-variant"
                  >
                    <p className="font-semibold text-on-surface">Payment status is being confirmed.</p>
                    <p className="mt-1">
                      Please don’t try to pay again yet. Check the order status in a moment, or contact support with your order number if it remains pending.
                    </p>
                    <button
                      type="button"
                      onClick={handleCheckPaymentStatus}
                      disabled={isCheckingPaymentStatus}
                      className="mt-3 min-h-[44px] px-4 rounded-lg border border-outline-variant font-semibold text-on-surface hover:bg-surface-container disabled:opacity-50"
                    >
                      {isCheckingPaymentStatus ? "Checking status…" : "Check payment status"}
                    </button>
                  </div>
                )}
                {hasLoadedPaymentAttemptState && !isPaymentStatusUncertain && orderPresentation.canRetryPayment && (
                  <button 
                    onClick={handleRetryPayment}
                    disabled={isRetrying}
                    className="w-full min-h-[48px] mt-4 bg-primary text-on-primary py-3 rounded-lg flex items-center justify-center gap-2 font-bold disabled:opacity-50"
                  >
                    <CreditCard className="w-5 h-5" />
                    {isRetrying ? "Processing..." : "Retry Payment"}
                  </button>
                )}
                {order.status === 'DELIVERED' && (() => {
                  const deliveredDate = order.deliveredAt ? new Date(order.deliveredAt) : null;
                  const daysSinceDelivery = deliveredDate 
                    ? (currentTime - deliveredDate.getTime()) / (1000 * 60 * 60 * 24)
                    : 0;
                  const isExpired = deliveredDate ? daysSinceDelivery > 7 : false;
                  const daysRemaining = deliveredDate ? Math.max(0, Math.ceil(7 - daysSinceDelivery)) : 7;
                  
                  const returnedQuantities: Record<string, number> = {};
                  if (order.returns) {
                    order.returns.forEach((r: any) => {
                      if (!['CANCELLED', 'REJECTED', 'REJECTED_AFTER_INSPECTION'].includes(r.status)) {
                        r.items.forEach((item: any) => {
                          returnedQuantities[item.variantId] = (returnedQuantities[item.variantId] || 0) + item.quantity;
                        });
                      }
                    });
                  }
                  const hasReturnableItems = order.items.some((item: any) => {
                    const remaining = item.quantity - (returnedQuantities[item.variantId] || 0);
                    return remaining > 0;
                  });

                  if (isExpired) {
                    return (
                      <div className="w-full mt-4 p-3 bg-surface-container-low border border-outline-variant/30 rounded-lg text-center">
                        <p className="text-xs font-sans font-bold text-on-surface-variant flex items-center justify-center gap-1.5">
                          <Clock className="w-4 h-4 text-outline" />
                          <span>Return window closed (7 days from delivery)</span>
                        </p>
                      </div>
                    );
                  }

                  if (!hasReturnableItems) {
                    return (
                      <div className="w-full mt-4 p-3 bg-blue-50 border border-blue-200 rounded-lg text-center dark:bg-blue-950/30 dark:border-blue-800">
                        <p className="text-xs font-sans font-bold text-blue-900 dark:text-blue-200 flex items-center justify-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4 text-blue-600" />
                          <span>All items in return process / returned</span>
                        </p>
                      </div>
                    );
                  }

                  return (
                    <div className="w-full mt-4 space-y-1.5">
                      <button 
                        onClick={() => setIsReturnModalOpen(true)}
                        className="w-full min-h-[48px] bg-surface-container border border-outline-variant/30 text-on-surface py-3 rounded-lg flex items-center justify-center gap-2 font-bold hover:bg-surface-container-high active:scale-[0.98] transition-colors cursor-pointer"
                      >
                        <Package className="w-5 h-5" />
                        <span>Return / Exchange Items</span>
                      </button>
                      <p className="text-xs text-center font-sans text-on-surface-variant">
                        Eligible for return or exchange ({daysRemaining} day{daysRemaining === 1 ? '' : 's'} left)
                      </p>
                    </div>
                  );
                })()}
              </div>
            </section>

            <section className="bg-surface-container-lowest border border-outline-variant/20 rounded-xl overflow-hidden p-4 sm:p-6 flex flex-col gap-3 sm:gap-4">
              <div className="flex items-center gap-2 text-on-surface mb-1 sm:mb-2">
                <MapPin className="text-outline w-5 h-5 shrink-0" />
                <h2 className="font-headline-sm text-lg sm:text-headline-sm">Delivering To</h2>
              </div>
              <div className="font-body-md text-sm sm:text-body-md text-on-surface space-y-1 min-w-0 break-words">
                <p className="font-semibold">{order.shippingAddress.fullName}</p>
                <p className="text-on-surface-variant">{cleanAddressLine(order.shippingAddress.addressLine1)}</p>
                {order.shippingAddress.addressLine2 && <p className="text-on-surface-variant">{cleanAddressLine(order.shippingAddress.addressLine2)}</p>}
                <p className="text-on-surface-variant">{formatCityStatePin(order.shippingAddress)}</p>
                <p className="text-on-surface-variant pt-2">Phone: <a href={`tel:${order.shippingAddress.phone}`} className="hover:text-primary underline-offset-2 hover:underline">{order.shippingAddress.phone}</a></p>
                {order.shippingAddress.alternatePhone && (
                  <p className="text-on-surface-variant text-xs font-sans">Alt Phone: {order.shippingAddress.alternatePhone}</p>
                )}
              </div>
            </section>
          </div>
        </div>
      </div>
      
      {isReturnModalOpen && (
        <ReturnRequestModal 
          order={order}
          onClose={() => setIsReturnModalOpen(false)}
          onSuccess={() => {
            setIsReturnModalOpen(false);
            fetchOrder(orderId);
            toast.success("Request submitted successfully");
          }}
        />
      )}

      {/* Cancel Items / Order Modal */}
      {isCancelModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-on-background/50 backdrop-blur-sm">
          <div className="bg-surface-container-lowest w-full max-w-lg rounded-2xl shadow-2xl border border-outline-variant/20 overflow-hidden flex flex-col max-h-[92vh] sm:max-h-[90vh]">
            <div className="p-4 sm:p-5 border-b border-outline-variant/10 flex justify-between items-center gap-3 bg-surface-container-low">
              <div className="min-w-0">
                <h3 className="font-bold text-base sm:text-lg text-on-surface">Order Cancellation</h3>
                <p className="text-xs text-on-surface-variant font-sans truncate">Order <span className="font-mono">#{order.orderNumber}</span></p>
              </div>
              <button onClick={() => setIsCancelModalOpen(false)} className="p-2 -mr-1 min-w-[40px] min-h-[40px] flex items-center justify-center hover:bg-surface-container rounded-full text-on-surface-variant shrink-0">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 sm:p-6 overflow-y-auto space-y-5">
              {cancelError && (
                <div className="p-3 bg-red-50 text-red-700 rounded-lg text-xs font-bold border border-red-200">{cancelError}</div>
              )}

              {/* Threshold Warning Banner */}
              {cancelMode === "ITEMS" && isBelowThresholdBlocked() && (
                <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-2">
                  <div className="font-bold flex items-center gap-1.5 text-amber-800">
                    <AlertTriangle className="w-4 h-4" />
                    Free Delivery Threshold Notice
                  </div>
                  <p className="leading-relaxed">
                    Cancelling these items reduces your active order value to{" "}
                    <strong className="font-sans">₹{Math.round(calculateRemainingEligibleSubtotal()).toLocaleString()}</strong>, which is below the{" "}
                    <strong className="font-sans">₹{freeShippingThreshold.toLocaleString()}</strong> free delivery threshold.
                  </p>
                  <p className="leading-relaxed">
                    Partial cancellation is not permitted when the remaining order falls below the free delivery threshold. Please cancel the entire order instead.
                  </p>
                  <button
                    type="button"
                    onClick={() => setCancelMode("ENTIRE")}
                    className="inline-flex items-center gap-1 text-xs font-bold text-amber-900 underline hover:text-amber-950 pt-1"
                  >
                    Switch to Cancel Entire Order →
                  </button>
                </div>
              )}
              {/* Cancellation Type Selector */}
              <div className="flex rounded-xl bg-surface-container-low p-1 border border-outline-variant/30 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => setCancelMode("ITEMS")}
                  className={`flex-1 py-2 text-center rounded-lg transition-colors ${
                    cancelMode === "ITEMS"
                      ? "bg-surface-bright text-on-surface shadow-xs"
                      : "text-on-surface-variant hover:text-on-surface"
                  }`}
                >
                  Cancel Selected Items
                </button>
                <button
                  type="button"
                  onClick={() => setCancelMode("ENTIRE")}
                  className={`flex-1 py-2 text-center rounded-lg transition-colors ${
                    cancelMode === "ENTIRE"
                      ? "bg-surface-bright text-on-surface shadow-xs"
                      : "text-on-surface-variant hover:text-on-surface"
                  }`}
                >
                  Cancel Entire Order
                </button>
              </div>

              {cancelMode === "ITEMS" ? (
                <div className="space-y-3">
                  <span className="block text-xs font-sans uppercase text-on-surface-variant font-bold">
                    Select Items &amp; Quantity to Cancel
                  </span>
                  <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                    {order.items
                      .filter((it: any) => (it.quantity - (it.cancelledQuantity || 0)) > 0)
                      .map((item: any) => {
                        const remaining = item.quantity - (item.cancelledQuantity || 0);
                        const selectedQty = selectedItemQuantities[item._id] || 0;
                        const isSelected = selectedQty > 0;
                        const discountRatio = order.subtotal > 0 ? ((order.discount || 0) / order.subtotal) : 0;
                        const unitPrice = (item.lineTotal / (item.quantity || 1)) * (1 - discountRatio);
                        const lineRefund = Math.round(selectedQty * unitPrice);

                        return (
                          <div
                            key={item._id}
                            className={`p-3 rounded-xl border transition-colors flex items-start sm:items-center justify-between gap-2.5 sm:gap-3 ${
                              isSelected
                                ? "bg-red-50/50 border-red-200"
                                : "bg-surface-container-low/50 border-outline-variant/20"
                            }`}
                          >
                            <div className="flex items-start sm:items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={(e) => {
                                  setSelectedItemQuantities((prev) => ({
                                    ...prev,
                                    [item._id]: e.target.checked ? remaining : 0,
                                  }));
                                }}
                                className="w-4 h-4 mt-0.5 sm:mt-0 shrink-0 rounded text-red-600 focus:ring-red-500 cursor-pointer"
                              />
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-on-surface truncate">{item.productName}</p>
                                <p className="text-[11px] text-on-surface-variant leading-relaxed">
                                  Size: {item.selectedSize} · Color: {item.selectedColor} · Max: {remaining}
                                </p>
                              </div>
                            </div>

                            <div className="flex flex-col items-end gap-1.5 sm:flex-row sm:items-center sm:gap-3 shrink-0">
                              {isSelected && (
                                <select
                                  value={selectedQty}
                                  onChange={(e) => {
                                    const val = parseInt(e.target.value, 10);
                                    setSelectedItemQuantities((prev) => ({
                                      ...prev,
                                      [item._id]: val,
                                    }));
                                  }}
                                  className="text-xs font-bold bg-surface-bright border border-outline-variant/50 rounded-lg p-1.5 text-on-surface"
                                >
                                  {Array.from({ length: remaining }, (_, i) => i + 1).map((n) => (
                                    <option key={n} value={n}>
                                      Qty: {n}
                                    </option>
                                  ))}
                                </select>
                              )}
                              <span className="text-xs font-bold font-sans text-on-surface min-w-[50px] text-right">
                                {isSelected ? `₹${lineRefund}` : `₹${item.unitPrice}`}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                </div>
              ) : (
                <div className="p-3.5 bg-surface-container-low rounded-xl border border-outline-variant/20 text-xs text-on-surface-variant space-y-1">
                  <p className="font-bold text-on-surface">Cancelling Entire Order</p>
                  <p>All items in this order will be cancelled, stock restored, and the total remaining amount refunded.</p>
                </div>
              )}

              {/* Refund Notice */}
              {order.paymentStatus === 'PAID' && (
                <div className="p-3 bg-green-50 border border-green-200 rounded-xl text-xs flex flex-wrap justify-between items-center gap-2 text-green-900">
                  <span className="font-medium">Estimated Automatic Refund:</span>
                  <span className="font-bold text-sm font-sans">₹{calculateEstimatedRefund().toLocaleString()}</span>
                </div>
              )}

              {/* Reason Selector */}
              <div>
                <label className="block text-xs font-sans uppercase text-on-surface mb-1 font-bold">Reason for Cancellation</label>
                <select
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  className="w-full bg-surface-container-low border border-outline-variant rounded-xl p-2.5 text-xs font-bold text-on-surface focus:outline-primary"
                >
                  <option value="CHANGED_MIND">Changed My Mind</option>
                  <option value="ORDERED_BY_MISTAKE">Ordered By Mistake</option>
                  <option value="DELIVERY_DELAY">Delivery Taking Too Long</option>
                  <option value="OTHER">Other Reason</option>
                </select>
              </div>
            </div>

            <div className="p-3 sm:p-4 border-t border-outline-variant/10 bg-surface-container-low flex flex-col-reverse sm:flex-row justify-end gap-2 sm:gap-3">
              <button
                onClick={() => setIsCancelModalOpen(false)}
                disabled={isCancelling}
                className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 border border-outline-variant font-sans text-xs font-bold rounded-xl text-on-surface-variant hover:bg-surface-container transition-colors disabled:opacity-50"
              >
                Keep Order
              </button>
              <button
                onClick={handleSubmitCancellation}
                disabled={isCancelling || (cancelMode === "ITEMS" && isBelowThresholdBlocked())}
                className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 bg-red-600 text-white font-sans text-xs font-bold rounded-xl hover:bg-red-700 transition-colors shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isCancelling
                  ? "Processing..."
                  : cancelMode === "ENTIRE"
                  ? "Confirm Order Cancellation"
                  : isBelowThresholdBlocked()
                  ? "Cancellation Blocked (Below Threshold)"
                  : "Cancel Selected Items"}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Share Tracking Modal */}
      <ShareTrackingModal
        orderId={order._id}
        orderNumber={order.orderNumber}
        initialToken={order.shareableTrackingToken}
        isOpen={isShareModalOpen}
        onClose={() => setIsShareModalOpen(false)}
      />
    </div>
    </>
  );
}
