"use client";

import { useOrderStore, type Order } from "@/store/useOrderStore";
import { useAuthStore } from "@/store/useAuthStore";
import { api } from "@/lib/api";
import { SignInRequiredState } from "@/components/auth/SignInRequiredState";
import {
  getOrderStatusBadges,
  getCustomerOrderPresentation,
  isExpiredUnpaidOrder,
  countActiveCustomerOrders,
  ORDER_STATUS_TONE_CLASSES,
  type OrderDisplayStatusKey,
} from "@/lib/orderStatus";
import { SITE_CONFIG } from "@/lib/seo";
import { useEffect, useState, useMemo, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { m } from "motion/react";
import {
  Package,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Truck,
  CheckCircle2,
  Clock,
  XCircle,
  PackageCheck,
  PackageMinus,
  RotateCcw,
  Undo2,
  Banknote,
  AlertCircle,
  Search,
  X,
  MapPin,
  Star,
  LayoutDashboard,
  Loader2,
  ArrowRight,
  Sparkles,
} from "lucide-react";

const ACCOUNT_TABS = [
  { label: "Overview", href: "/account", icon: LayoutDashboard },
  { label: "Orders", href: "/account/orders", icon: Package, active: true },
  { label: "Addresses", href: "/account/addresses", icon: MapPin },
  { label: "Reviews", href: "/account/reviews", icon: Star },
];

const INITIAL_VISIBLE_COUNT = 5;
const LAZY_LOAD_BATCH_SIZE = 5;

type OrderStatusFilter = "ALL" | OrderDisplayStatusKey;

const ORDER_STATUS_FILTERS: { key: OrderStatusFilter; label: string }[] = [
  { key: "ALL", label: "ALL" },
  { key: "DELIVERED", label: "DELIVERED" },
  { key: "SHIPPED", label: "IN TRANSIT" },
  { key: "PROCESSING", label: "PROCESSING" },
  { key: "CONFIRMED", label: "CONFIRMED" },
  { key: "PENDING", label: "PENDING" },
  { key: "PARTIALLY_CANCELLED", label: "PARTIALLY CANCELLED" },
  { key: "RETURN_REQUESTED", label: "RETURN IN PROGRESS" },
  { key: "RETURNED", label: "RETURNED" },
  { key: "REFUNDED", label: "REFUNDED" },
  { key: "CANCELLED", label: "CANCELLED" },
  { key: "PAYMENT_FAILED", label: "PAYMENT FAILED" },
  { key: "EXPIRED", label: "EXPIRED" },
];

export function OrdersClient() {
  const router = useRouter();
  const { isAuthenticated, isLoading: authLoading } = useAuthStore();
  const {
    orders,
    fetchOrders,
    fetchMoreOrders,
    hasMore: hasMoreServerOrders,
    isLoadingMore: isLoadingMoreServerOrders,
    activeOrdersCount: storeActiveOrdersCount,
    isLoading,
  } = useOrderStore();

  // Filter & Search State
  const [statusFilter, setStatusFilter] = useState<OrderStatusFilter>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [showExpiredAttempts, setShowExpiredAttempts] = useState(false);

  // Pagination & Lazy Load State
  const [isInfiniteMode, setIsInfiniteMode] = useState(false);
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_COUNT);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loyaltyEarnRatePercent, setLoyaltyEarnRatePercent] = useState<number | null>(null);
  const [earnedByOrderNumber, setEarnedByOrderNumber] = useState<Record<string, number>>({});

  // Sentinel ref for Intersection Observer
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  // Initial Fetch
  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      fetchOrders();
      api
        .get("/loyalty/me")
        .then((res) => {
          if (res.data?.success && res.data.data) {
            if (typeof res.data.data.earnRatePercent === "number") {
              setLoyaltyEarnRatePercent(res.data.data.earnRatePercent);
            }
            const map: Record<string, number> = {};
            if (Array.isArray(res.data.data.history)) {
              for (const tx of res.data.data.history) {
                if (
                  tx?.type === "EARN" &&
                  tx?.source === "ORDER_PURCHASE" &&
                  tx?.orderNumber &&
                  typeof tx?.points === "number"
                ) {
                  map[tx.orderNumber] = (map[tx.orderNumber] || 0) + tx.points;
                }
              }
            }
            setEarnedByOrderNumber(map);
          }
        })
        .catch(() => {});
    }
  }, [authLoading, isAuthenticated, fetchOrders]);

  // Filtered Orders Computation
  const filteredOrders = useMemo(() => {
    return orders.filter((order) => {
      // Status filter — match the primary status or any supplementary badge
      if (
        statusFilter !== "ALL" &&
        !getOrderStatusBadges(order).some((badge) => badge.key === statusFilter)
      ) {
        return false;
      }

      // Search query filter (Order number or item name)
      if (searchQuery.trim()) {
        const query = searchQuery.trim().toLowerCase();
        const matchesNumber = order.orderNumber.toLowerCase().includes(query);
        const matchesItem = order.items.some((item) =>
          item.productName.toLowerCase().includes(query)
        );
        return matchesNumber || matchesItem;
      }

      return true;
    });
  }, [orders, statusFilter, searchQuery]);

  // Status Counts for Chips
  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { ALL: orders.length };
    for (const order of orders) {
      for (const badge of getOrderStatusBadges(order)) {
        // Partial-return is descriptive only; the RETURNED filter covers it.
        if (badge.key === "PARTIAL_RETURN") continue;
        counts[badge.key] = (counts[badge.key] || 0) + 1;
      }
    }
    return counts;
  }, [orders]);

  // Split expired unpaid checkout attempts out of the main ALL view unless searching/filtering specifically
  const isSplittingExpired = statusFilter === "ALL" && !searchQuery.trim();
  const primaryOrders = useMemo(
    () =>
      isSplittingExpired
        ? filteredOrders.filter((o) => !isExpiredUnpaidOrder(o))
        : filteredOrders,
    [filteredOrders, isSplittingExpired]
  );
  const expiredAttempts = useMemo(
    () =>
      isSplittingExpired
        ? filteredOrders.filter((o) => isExpiredUnpaidOrder(o))
        : [],
    [filteredOrders, isSplittingExpired]
  );

  // Slice visible orders
  const visibleOrders = useMemo(() => {
    if (!isInfiniteMode) {
      return primaryOrders.slice(0, INITIAL_VISIBLE_COUNT);
    }
    return primaryOrders.slice(0, visibleCount);
  }, [primaryOrders, isInfiniteMode, visibleCount]);

  const hasMoreOrders = isInfiniteMode && visibleCount < primaryOrders.length;
  const canExpandToAll = !isInfiniteMode && primaryOrders.length > INITIAL_VISIBLE_COUNT;

  // Handle "View All Orders" Click
  const handleViewAllClick = () => {
    setIsInfiniteMode(true);
    setVisibleCount(Math.min(INITIAL_VISIBLE_COUNT + LAZY_LOAD_BATCH_SIZE, primaryOrders.length));
  };

  // Handle "Collapse to Recent 5" Click
  const handleCollapseClick = () => {
    setIsInfiniteMode(false);
    setVisibleCount(INITIAL_VISIBLE_COUNT);
    window.scrollTo({ top: 120, behavior: "smooth" });
  };

  // Intersection Observer for Infinite Scrolling Lazy Loading
  const loadNextBatch = useCallback(() => {
    if (isLoadingMore || !hasMoreOrders) return;

    setIsLoadingMore(true);
    setTimeout(() => {
      setVisibleCount((prev) => Math.min(prev + LAZY_LOAD_BATCH_SIZE, primaryOrders.length));
      setIsLoadingMore(false);
    }, 450);
  }, [isLoadingMore, hasMoreOrders, primaryOrders.length]);

  useEffect(() => {
    if (!isInfiniteMode || !hasMoreOrders) return;

    const currentSentinel = sentinelRef.current;
    if (!currentSentinel) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const first = entries[0];
        if (first.isIntersecting) {
          loadNextBatch();
        }
      },
      {
        root: null,
        rootMargin: "200px",
        threshold: 0.1,
      }
    );

    observer.observe(currentSentinel);

    return () => {
      observer.disconnect();
    };
  }, [isInfiniteMode, hasMoreOrders, loadNextBatch]);

  // Status icon mapping for the derived status badges
  const getStatusIcon = (key: string) => {
    switch (key) {
      case "DELIVERED":
        return CheckCircle2;
      case "SHIPPED":
        return Truck;
      case "PROCESSING":
      case "PENDING":
      case "EXPIRED":
        return Clock;
      case "CONFIRMED":
        return PackageCheck;
      case "CANCELLED":
        return XCircle;
      case "PARTIALLY_CANCELLED":
        return PackageMinus;
      case "RETURN_REQUESTED":
        return Undo2;
      case "RETURNED":
        return RotateCcw;
      case "REFUNDED":
        return Banknote;
      case "PAYMENT_FAILED":
        return AlertCircle;
      default:
        return Package;
    }
  };

  // Customer-friendly fulfilment information
  const getFulfilmentInfo = (order: Order, primaryStatusKey: string) => {
    if (order.status === "DELIVERED" || primaryStatusKey === "DELIVERED") {
      return {
        label: "Delivered",
        description: "Delivered via Express Courier Partner",
        isShipped: true,
      };
    }
    if (order.status === "SHIPPED" || primaryStatusKey === "SHIPPED") {
      return {
        label: "In Transit",
        description: order.shipment?.carrier
          ? `In Transit · ${order.shipment.carrier}`
          : "In Transit · Handed over to courier partner",
        isShipped: true,
      };
    }
    if (primaryStatusKey === "RETURNED") {
      return {
        label: "Returned",
        description: "Return completed · Refund is credited to original payment method",
        isShipped: true,
      };
    }
    if (primaryStatusKey === "RETURN_REQUESTED") {
      return {
        label: "Return in progress",
        description: "Return in progress · Pickup and inspection updates available in order details",
        isShipped: true,
      };
    }
    if (primaryStatusKey === "REFUNDED" || order.paymentStatus === "REFUNDED") {
      return {
        label: "Refunded",
        description: "Refund processed to original payment method",
        isShipped: false,
      };
    }
    if (order.status === "CONFIRMED") {
      return {
        label: "Packed & ready to ship",
        description: "Packed & ready to ship",
        pendingNote: "Tracking will appear here once your order ships",
        isShipped: false,
      };
    }
    if (order.status === "PROCESSING") {
      return {
        label: "In preparation",
        description: "In preparation & quality inspection",
        pendingNote: "Tracking will appear here once your order ships",
        isShipped: false,
      };
    }
    if (order.status === "CANCELLED") {
      const hasPending =
        (order.refunds ?? []).some((r: any) =>
          ["PENDING", "PROCESSING"].includes(String(r.status || "").toUpperCase())
        ) || order.paymentStatus === "PAID";

      if (hasPending) {
        return {
          label: "Refund in progress",
          description: "Refund in progress · Typically reflects within 5-7 business days",
          isShipped: false,
        };
      }
      return {
        label: "Cancelled",
        description: "Order cancelled · No further shipment will be dispatched",
        isShipped: false,
      };
    }
    if (order.status === "EXPIRED") {
      return {
        label: "Expired",
        description:
          order.paymentStatus === "FAILED"
            ? "Payment failed & window expired · Order was not confirmed"
            : "Payment window expired · Order was not confirmed",
        isShipped: false,
      };
    }
    if (order.paymentStatus === "FAILED") {
      return {
        label: "Payment failed",
        description: "Payment failed · Retry payment from order details",
        isShipped: false,
      };
    }

    return {
      label: "Packed & ready to ship",
      description: "Packed & ready to ship",
      pendingNote: "Tracking will appear here once your order ships",
      isShipped: false,
    };
  };

  const activeOrderCount = useMemo(
    () => Math.max(storeActiveOrdersCount || 0, countActiveCustomerOrders(orders)),
    [storeActiveOrdersCount, orders]
  );

  const renderOrderCard = (order: Order, index: number) => {
    const itemCount = order.items.reduce((acc, item) => acc + (item.quantity || 1), 0);
    const statusBadges = getOrderStatusBadges(order);
    const primaryStatus = statusBadges[0];
    const StatusIcon = getStatusIcon(primaryStatus.key);
    const fulfilmentInfo = getFulfilmentInfo(order, primaryStatus.key);
    const presentation = getCustomerOrderPresentation(order);

    return (
      <div
        key={order._id || index}
        className="bg-surface-container-lowest border border-outline-variant/60 rounded-2xl overflow-hidden shadow-xs hover:border-on-surface transition-[border-color,box-shadow] duration-200 streetwear-card"
      >
        {/* Order Summary Top Bar */}
        <div className="p-4 sm:p-5 bg-surface-container-low/70 border-b border-outline-variant/30 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-sans text-xs">
            <span className="font-mono font-bold text-on-surface text-sm tracking-tight whitespace-nowrap">
              #{order.orderNumber}
            </span>
            <span aria-hidden="true" className="text-outline">·</span>
            <span className="text-on-surface-variant whitespace-nowrap">
              {new Date(order.createdAt).toLocaleDateString("en-IN", {
                day: "numeric",
                month: "short",
                year: "numeric",
              })}
            </span>
            <span aria-hidden="true" className="text-outline">·</span>
            <span className="font-bold text-on-surface whitespace-nowrap tabular-nums">
              <span className="text-on-surface-variant font-normal mr-1">{presentation.topAmountLabel}</span>
              ₹{order.total.toLocaleString("en-IN")}
            </span>
            <span className="text-on-surface-variant text-[11px] whitespace-nowrap tabular-nums">
              ({itemCount} {itemCount === 1 ? "item" : "items"})
            </span>
          </div>

          <div className="flex items-center justify-between sm:justify-end w-full sm:w-auto gap-3 pt-2 sm:pt-0 border-t sm:border-t-0 border-outline-variant/30">
            <div className="flex flex-wrap items-center gap-1.5">
              {order.status === "CONFIRMED" ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-sans text-xs font-bold uppercase tracking-wider bg-brand/10 text-brand border border-brand/20">
                  <PackageCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>Packed &amp; ready to ship</span>
                </span>
              ) : (
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-sans text-xs font-bold uppercase tracking-wider border ${ORDER_STATUS_TONE_CLASSES[primaryStatus.tone]}`}
                >
                  <StatusIcon className="w-3.5 h-3.5 shrink-0" />
                  <span>{primaryStatus.label}</span>
                </span>
              )}
              {statusBadges.slice(1).map((badge) => (
                <span
                  key={badge.key}
                  className={`inline-flex items-center px-2 py-1 rounded-full font-sans text-xs font-bold uppercase tracking-wider border ${ORDER_STATUS_TONE_CLASSES[badge.tone]}`}
                >
                  {badge.label}
                </span>
              ))}
            </div>

            <button
              onClick={() => router.push(`/account/orders/${order._id}`)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-on-surface text-white font-sans text-xs uppercase tracking-wider font-bold hover:bg-brand transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] shrink-0 min-h-[36px] cursor-pointer"
              aria-label={`View details for order ${order.orderNumber}`}
            >
              <span>{presentation.detailsCtaLabel}</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Items Preview List */}
        <div className="p-4 sm:p-5 divide-y divide-outline-variant/20">
          {order.items.map((item, idx) => (
            <div
              key={idx}
              className="flex items-start sm:items-center gap-4 py-3.5 first:pt-0 last:pb-0"
            >
              {/* Product Thumbnail */}
              <Link
                href={`/shop/${item.productSlug || item.productId}`}
                className="w-16 h-20 sm:w-20 sm:h-24 bg-surface-container-high rounded-xl overflow-hidden relative shrink-0 border border-outline-variant/30 block hover:border-on-surface/40 transition-colors"
                aria-label={`View ${item.productName}`}
              >
                <Image
                  src={item.productImage || "/logo.png"}
                  alt={item.productName}
                  fill
                  sizes="(max-width: 640px) 64px, 80px"
                  className="object-cover"
                />
              </Link>

              {/* Product Metadata — Wrap title naturally, never truncate */}
              <div className="min-w-0 flex-1">
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
                  <Link
                    href={`/shop/${item.productSlug || item.productId}`}
                    className="font-headline-sm font-bold text-sm sm:text-base text-on-surface leading-snug break-words hover:text-brand hover:underline transition-colors"
                  >
                    {item.productName}
                  </Link>
                  <div className="flex items-baseline gap-1.5 shrink-0 sm:pt-0.5">
                    <span className="font-sans text-xs sm:text-sm font-bold text-on-surface tabular-nums">
                      ₹{item.lineTotal.toLocaleString("en-IN")}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 font-sans text-xs text-on-surface-variant mt-2 flex-wrap">
                  {item.selectedSize && (
                    <span className="bg-surface-container-high px-2 py-0.5 rounded text-[11px] font-bold text-on-surface">
                      Size: {item.selectedSize}
                    </span>
                  )}
                  {item.selectedColor && (
                    <span className="bg-surface-container-high px-2 py-0.5 rounded text-[11px] font-bold text-on-surface">
                      Color: {item.selectedColor}
                    </span>
                  )}
                  <span aria-hidden="true" className="text-outline">·</span>
                  <span>
                    Qty: <strong className="text-on-surface">{item.quantity}</strong>
                  </span>
                </div>

                {item.isCustomized && (
                  <div className="mt-2 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-brand/10 text-brand font-sans text-xs uppercase font-bold border border-brand/20">
                    <Sparkles className="w-3 h-3 text-brand" />
                    <span>Custom Graphic Print</span>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Price Breakdown: Reconciles Item Price with Order Total / Total Paid */}
        <div className="px-4 sm:px-5 py-3 bg-surface-container-low/35 border-t border-outline-variant/20 flex flex-col sm:flex-row sm:items-center sm:justify-end gap-x-6 gap-y-1.5 text-xs font-sans">
          <div className="flex flex-wrap items-center justify-between sm:justify-end gap-x-4 gap-y-1.5 text-on-surface-variant tabular-nums">
            <div className="flex items-center gap-1.5">
              <span className="text-on-surface-variant">Item total:</span>
              <span className="font-semibold text-on-surface">
                ₹{order.subtotal.toLocaleString("en-IN")}
              </span>
            </div>

            {order.discount > 0 && (
              <div className="flex items-center gap-1.5 text-brand font-medium">
                <span>Discount{order.couponCode ? ` (${order.couponCode})` : ""}:</span>
                <span className="font-semibold">
                  -₹{order.discount.toLocaleString("en-IN")}
                </span>
              </div>
            )}

            <div className="flex items-center gap-1.5">
              <span className="text-on-surface-variant">Delivery:</span>
              <span
                className={
                  order.shipping === 0
                    ? "text-emerald-700 font-bold uppercase text-[11px]"
                    : "font-semibold text-on-surface"
                }
              >
                {order.shipping > 0 ? `₹${order.shipping.toLocaleString("en-IN")}` : "FREE"}
              </span>
            </div>

            {order.tax > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="text-on-surface-variant">Taxes:</span>
                <span className="font-semibold text-on-surface">
                  ₹{order.tax.toLocaleString("en-IN")}
                </span>
              </div>
            )}

            <div className="flex items-center gap-1.5 sm:pl-3 sm:border-l sm:border-outline-variant/40 font-bold text-on-surface">
              <span className="text-on-surface-variant">{presentation.summaryTotalLabel}</span>
              <span className="text-sm font-bold text-on-surface">
                ₹{order.total.toLocaleString("en-IN")}
              </span>
            </div>

            {(() => {
              const earnedPts = earnedByOrderNumber[order.orderNumber] || 0;
              const hasReturn = getOrderStatusBadges(order).some(
                (b) => b.key === "RETURN_REQUESTED" || b.key === "RETURNED"
              );
              const estPts =
                loyaltyEarnRatePercent !== null
                  ? Math.floor(Math.max(0, order.total) * (loyaltyEarnRatePercent / 100))
                  : 0;

              if (earnedPts > 0) {
                return (
                  <div className="flex items-center gap-1 sm:pl-3 sm:border-l sm:border-outline-variant/40 text-emerald-700 font-semibold">
                    <span>Reward Earned:</span>
                    <span>+{earnedPts.toLocaleString("en-IN")} pts</span>
                  </div>
                );
              }
              if (
                order.status !== "CANCELLED" &&
                order.status !== "EXPIRED" &&
                order.paymentStatus === "PAID"
              ) {
                if (hasReturn) {
                  return (
                    <div className="flex items-center gap-1 sm:pl-3 sm:border-l sm:border-outline-variant/40 text-amber-700 font-medium">
                      <span>Reward:</span>
                      <span>Held (Return)</span>
                    </div>
                  );
                }
                if (estPts > 0) {
                  return (
                    <div className="flex items-center gap-1 sm:pl-3 sm:border-l sm:border-outline-variant/40 text-emerald-700 font-semibold">
                      <span>Est. Reward:</span>
                      <span>~+{estPts.toLocaleString("en-IN")} pts</span>
                    </div>
                  );
                }
              }
              return null;
            })()}
          </div>
        </div>

        {/* Card Footer Logistics & Fulfilment State */}
        <div className="px-4 sm:px-5 py-3.5 bg-surface-container-low/50 border-t border-outline-variant/30 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs font-sans">
          <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2.5 min-w-0">
            <div className="flex items-center gap-2 text-on-surface font-semibold min-w-0">
              {primaryStatus.key === "PAYMENT_FAILED" || primaryStatus.key === "CANCELLED" ? (
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              ) : primaryStatus.key === "EXPIRED" || primaryStatus.key === "PENDING" ? (
                <Clock className="w-4 h-4 text-on-surface-variant shrink-0" />
              ) : primaryStatus.key === "SHIPPED" ? (
                <Truck className="w-4 h-4 text-blue-600 shrink-0" />
              ) : primaryStatus.key === "DELIVERED" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <PackageCheck className="w-4 h-4 text-brand shrink-0" />
              )}
              <span>{fulfilmentInfo.description}</span>
            </div>
            {fulfilmentInfo.pendingNote && !fulfilmentInfo.isShipped && (
              <div className="flex items-center gap-2 text-on-surface-variant">
                <span aria-hidden="true" className="hidden sm:inline text-outline">·</span>
                <span className="text-[11px] sm:text-xs text-on-surface-variant italic">
                  {fulfilmentInfo.pendingNote}
                </span>
              </div>
            )}
          </div>

          {presentation.canTrackOrder ? (
            <Link
              href={`/account/orders/${order._id}#tracking`}
              aria-label={`Track order #${order.orderNumber}`}
              className="inline-flex items-center gap-1.5 text-on-surface hover:text-brand font-bold uppercase transition-colors hover:underline shrink-0 text-xs self-start sm:self-auto"
            >
              <span>Track your order</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          ) : presentation.canRetryPayment ? (
            <Link
              href={`/account/orders/${order._id}`}
              aria-label={`Retry payment for order #${order.orderNumber}`}
              className="inline-flex items-center gap-1.5 text-brand hover:underline font-bold uppercase transition-colors shrink-0 text-xs self-start sm:self-auto"
            >
              <span>Retry payment</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          ) : (
            <div className="flex flex-wrap items-center gap-4 self-start sm:self-auto shrink-0">
              {presentation.canWriteReview && (
                <Link
                  href="/account/reviews"
                  className="inline-flex items-center gap-1.5 text-brand hover:underline font-bold uppercase transition-colors text-xs"
                >
                  <Star className="w-3.5 h-3.5" />
                  <span>Write a review</span>
                </Link>
              )}
              <Link
                href={`/account/orders/${order._id}`}
                aria-label={`View details for order #${order.orderNumber}`}
                className="inline-flex items-center gap-1.5 text-on-surface-variant hover:text-brand font-bold uppercase transition-colors hover:underline text-xs"
              >
                <span>View order details</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          )}
        </div>
      </div>
    );
  };

  if (authLoading) {
    return (
      <div className="w-full max-w-5xl mx-auto flex flex-col pb-8 sm:pb-12 lg:pb-8 animate-pulse min-h-[720px]">
        {/* Navigation Tabs Skeleton */}
        <div className="relative mb-6 sm:mb-8">
          <div className="overflow-x-auto hide-scrollbar -mx-4 px-4 sm:mx-0 sm:px-0 flex items-center gap-1.5 sm:gap-2 pb-1 border-b border-outline-variant/40">
            {ACCOUNT_TABS.map((tab) => {
              const Icon = tab.icon;
              return (
                <div
                  key={tab.href}
                  className={`shrink-0 whitespace-nowrap flex items-center gap-2 px-2.5 sm:px-4 py-2 sm:py-2.5 rounded-lg font-sans text-xs font-bold uppercase tracking-wider min-h-[40px] ${
                    tab.active ? "bg-on-surface text-white" : "text-on-surface-variant"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <span>{tab.label}</span>
                  {tab.active && (
                    <span className="bg-white/20 text-white text-xs px-1.5 py-0.2 rounded-full font-sans min-w-[20px] text-center inline-block">
                      {orders.length > 0 ? orders.length : <span className="inline-block w-2.5 h-2 bg-white/40 rounded-full" />}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Header Section Skeleton */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4 mb-6 sm:mb-8 pb-6 border-b border-outline-variant/40">
          <div>
            <div className="flex items-center gap-3 mb-1.5 min-h-[36px]">
              <div className="h-9 w-48 bg-surface-container rounded" />
              <div className="h-5 w-20 bg-surface-container rounded-md" />
            </div>
            <div className="h-4 w-72 bg-surface-container rounded" />
          </div>
        </div>

        {/* Order Card Rows Skeleton */}
        <div className="space-y-6">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="bg-surface-container-lowest border border-outline-variant/60 rounded-2xl overflow-hidden shadow-xs"
            >
              <div className="p-4 sm:p-5 bg-surface-container-low/70 border-b border-outline-variant/30 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="h-5 w-24 bg-surface-container rounded" />
                  <span className="text-on-surface-variant" aria-hidden="true">·</span>
                  <div className="h-4 w-20 bg-surface-container rounded" />
                  <span className="text-on-surface-variant" aria-hidden="true">·</span>
                  <div className="h-4 w-28 bg-surface-container rounded" />
                </div>
                <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end">
                  <div className="h-6 w-32 bg-surface-container rounded-full" />
                  <div className="h-8 w-28 bg-surface-container rounded-lg" />
                </div>
              </div>
              <div className="p-4 sm:p-5 flex items-start sm:items-center gap-4">
                <div className="w-16 h-20 sm:w-20 sm:h-24 bg-surface-container rounded-xl shrink-0" />
                <div className="flex-1 space-y-2.5">
                  <div className="h-5 w-3/4 max-w-sm bg-surface-container rounded" />
                  <div className="h-4 w-32 bg-surface-container rounded" />
                  <div className="h-3.5 w-48 bg-surface-container-low rounded" />
                </div>
              </div>
              <div className="px-4 sm:px-5 py-3.5 bg-surface-container-low/50 border-t border-outline-variant/30 flex justify-between items-center">
                <div className="h-4 w-44 bg-surface-container rounded" />
                <div className="h-4 w-28 bg-surface-container rounded" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <SignInRequiredState context="orders" redirectPath="/account/orders" />;
  }

  return (
    <div className="w-full max-w-5xl mx-auto flex flex-col pb-8 sm:pb-12 lg:pb-8 min-h-[620px]">
      {/* Account Navigation Tabs */}
      <div className="relative mb-6 sm:mb-8">
        <div className="overflow-x-auto hide-scrollbar -mx-4 px-4 sm:mx-0 sm:px-0 flex items-center gap-1.5 sm:gap-2 pb-1 border-b border-outline-variant/40">
          {ACCOUNT_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = tab.active;
            return (
              <Link
                key={tab.href}
                href={tab.href}
                className={`shrink-0 whitespace-nowrap flex items-center gap-2 px-2.5 sm:px-4 py-2 sm:py-2.5 rounded-lg font-sans text-xs font-bold uppercase tracking-wider transition-all min-h-[40px] ${
                  isActive
                    ? "bg-on-surface text-white shadow-xs"
                    : "text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low"
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
                {isActive && (
                  <span className={`text-xs px-1.5 py-0.2 rounded-full font-sans min-w-[20px] text-center inline-block tabular-nums ${
                    activeOrderCount > 0 ? "bg-white/20 text-white" : "bg-transparent text-transparent"
                  }`}>
                    {activeOrderCount > 0 ? activeOrderCount : ""}
                  </span>
                )}
              </Link>
            );
          })}
        </div>
        {/* Subtle fade hint on mobile indicating scrollable row without word clipping */}
        <div className="pointer-events-none absolute right-0 top-0 bottom-1 w-8 bg-gradient-to-l from-surface to-transparent sm:hidden" />
      </div>

      {/* Header Section */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4 mb-6 sm:mb-8 pb-6 border-b border-outline-variant/40">
        <div>
          <div className="flex items-center gap-3 mb-1.5 min-h-[36px]">
            <h1 className="font-headline-lg text-2xl sm:text-3xl lg:text-4xl font-bold text-on-surface uppercase tracking-tight">
              ORDER HISTORY
            </h1>
            <span className="inline-flex items-center min-h-[22px]">
              {isLoading ? (
                <span className="h-5 w-20 bg-surface-container rounded-md inline-block animate-pulse" />
              ) : activeOrderCount > 0 ? (
                <span className="bg-surface-container-high text-on-surface font-sans text-xs font-bold uppercase px-2.5 py-0.5 rounded-md tabular-nums">
                  {activeOrderCount} {activeOrderCount === 1 ? "Order" : "Orders"}
                </span>
              ) : null}
            </span>
          </div>
          <p className="font-body-md text-xs sm:text-sm text-on-surface-variant max-w-xl leading-relaxed">
            See where your order is, download your GST invoice, and manage returns — all in one place.
          </p>
        </div>
      </div>

      {/* Filter and Search Bar (Gated: only shown when store scale needs them: orders > 5) */}
      {orders.length > 5 && (
        <div className="mb-6 sm:mb-8 space-y-4">
          <div className="flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
            {/* Status Tabs */}
            <div className="flex items-center gap-1.5 overflow-x-auto hide-scrollbar pb-1">
              {ORDER_STATUS_FILTERS.map(({ key: filterKey, label }) => {
                const count = statusCounts[filterKey] || 0;
                if (filterKey !== "ALL" && count === 0) return null;
                const isSelected = statusFilter === filterKey;
                return (
                  <button
                    key={filterKey}
                    onClick={() => {
                      setStatusFilter(filterKey);
                      setVisibleCount(INITIAL_VISIBLE_COUNT);
                    }}
                    className={`px-3 py-1.5 rounded-lg font-sans text-xs font-bold uppercase tracking-wider transition-all flex items-center gap-1.5 shrink-0 ${
                      isSelected
                        ? "bg-on-surface text-white shadow-xs"
                        : "bg-surface-container-low text-on-surface-variant hover:text-on-surface hover:bg-surface-container"
                    }`}
                  >
                    <span>{label}</span>
                    <span
                      className={`text-xs px-1.5 py-0.2 rounded-full font-sans ${
                        isSelected ? "bg-white/20 text-white" : "bg-surface-container-high text-on-surface-variant"
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Search Input */}
            <div className="relative min-w-[240px] sm:w-72">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setVisibleCount(INITIAL_VISIBLE_COUNT);
                }}
                placeholder="Search order # or item name..."
                className="w-full pl-9 pr-8 py-2 bg-surface-container-low border border-outline-variant/60 rounded-lg text-xs font-sans text-on-surface placeholder:text-outline focus:outline-none focus:border-brand focus:bg-surface-container-lowest transition-colors"
              />
              <Search className="w-3.5 h-3.5 text-outline absolute left-3 top-2.5 pointer-events-none" />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2.5 top-2.5 text-outline hover:text-on-surface p-0.5 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Clean Order View Count */}
          <div className="flex items-center justify-between text-xs font-sans text-on-surface-variant pt-1">
            <div>
              <span>
                Showing {Math.min(visibleOrders.length, primaryOrders.length)} of {primaryOrders.length} {primaryOrders.length === 1 ? "order" : "orders"}
              </span>
            </div>

            {isInfiniteMode && (
              <button
                onClick={handleCollapseClick}
                className="inline-flex items-center gap-1 text-on-surface-variant hover:text-brand font-bold uppercase tracking-wider hover:underline cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" />
                <span>Show Recent 5</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Content: Loading, Empty, or Order Cards */}
      {isLoading && orders.length === 0 ? (
        /* Skeleton Order Cards */
        <div className="space-y-6 animate-pulse">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="bg-surface-container-lowest border border-outline-variant/60 rounded-2xl overflow-hidden shadow-xs"
            >
              <div className="p-4 sm:p-5 bg-surface-container-low/70 border-b border-outline-variant/30 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="h-5 w-24 bg-surface-container rounded" />
                  <span className="text-on-surface-variant" aria-hidden="true">·</span>
                  <div className="h-4 w-20 bg-surface-container rounded" />
                  <span className="text-on-surface-variant" aria-hidden="true">·</span>
                  <div className="h-4 w-28 bg-surface-container rounded" />
                </div>
                <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end">
                  <div className="h-6 w-32 bg-surface-container rounded-full" />
                  <div className="h-8 w-28 bg-surface-container rounded-lg" />
                </div>
              </div>
              <div className="p-4 sm:p-5 flex items-start sm:items-center gap-4">
                <div className="w-16 h-20 sm:w-20 sm:h-24 bg-surface-container rounded-xl shrink-0" />
                <div className="flex-1 space-y-2.5">
                  <div className="h-5 w-3/4 max-w-sm bg-surface-container rounded" />
                  <div className="h-4 w-32 bg-surface-container rounded" />
                  <div className="h-3.5 w-48 bg-surface-container-low rounded" />
                </div>
              </div>
              <div className="px-4 sm:px-5 py-3.5 bg-surface-container-low/50 border-t border-outline-variant/30 flex justify-between items-center">
                <div className="h-4 w-44 bg-surface-container rounded" />
                <div className="h-4 w-28 bg-surface-container rounded" />
              </div>
            </div>
          ))}
        </div>
      ) : orders.length === 0 ? (
        /* Warm & Reassuring Empty State */
        <div className="text-center py-10 px-6 sm:px-10 bg-surface-container-lowest border border-outline-variant/50 rounded-2xl max-w-lg mx-auto shadow-xs space-y-5 min-h-[360px]">
          <div className="w-24 h-28 mx-auto relative rounded-xl overflow-hidden bg-surface-container border border-outline-variant/40 shadow-inner">
            <Image
              src="https://images.unsplash.com/photo-1523381210434-271e8be1f52b?q=80&w=400&auto=format&fit=crop"
              alt="Tailored Apparel Collection"
              fill
              priority
              sizes="96px"
              className="object-cover"
            />
          </div>
          <div className="space-y-2">
            <h2 className="font-headline-sm text-xl font-bold text-on-surface uppercase tracking-tight">
              Your orders will appear here
            </h2>
            <p className="font-body-md text-xs sm:text-sm text-on-surface-variant max-w-md mx-auto leading-relaxed">
              When you order tailored Nehru jackets or menswear from Virasat Club, your live delivery tracking, garments specs, and official GST invoices will be ready right here.
            </p>
          </div>
          <div className="p-4 bg-surface-container-low/80 rounded-xl border border-outline-variant/40 text-xs text-on-surface-variant space-y-2 text-left font-sans">
            <div className="flex items-start gap-2">
              <Clock className="w-4 h-4 text-brand shrink-0 mt-0.5" />
              <p className="text-[11px] sm:text-xs leading-relaxed text-on-surface-variant">
                <strong className="text-on-surface font-bold">Just placed an order?</strong> Orders can take a few minutes to appear after payment while your bank verifies the transaction.
              </p>
            </div>
            <div className="pt-2 border-t border-outline-variant/30 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs text-on-surface-variant">
              <span>Need help with an order?</span>
              <div className="flex items-center gap-3 text-on-surface font-bold">
                <a href={`mailto:${SITE_CONFIG.email}`} className="hover:text-brand transition-colors underline">
                  {SITE_CONFIG.email}
                </a>
                <span aria-hidden="true" className="text-on-surface-variant">·</span>
                <a href={`tel:${SITE_CONFIG.telephone}`} className="hover:text-brand transition-colors">
                  {SITE_CONFIG.telephone}
                </a>
              </div>
            </div>
          </div>
          <div className="pt-1">
            <Link
              href="/shop"
              className="inline-flex items-center gap-2 px-6 py-3 bg-brand text-white font-sans text-xs uppercase tracking-wider font-bold rounded-lg hover:bg-brand-hover transition-all shadow-sm active:scale-98 min-h-[44px]"
            >
              <span>Explore Collection</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      ) : filteredOrders.length === 0 ? (
        /* No Search Matches */
        <div className="text-center py-12 px-6 bg-surface-container-lowest border border-outline-variant/40 rounded-2xl max-w-md mx-auto shadow-xs space-y-3">
          <Search className="w-8 h-8 text-on-surface-variant mx-auto mb-1 stroke-[1.5]" />
          <h3 className="font-headline-sm text-base font-bold text-on-surface uppercase tracking-tight">
            No Matching Orders Found
          </h3>
          <p className="font-body-md text-xs text-on-surface-variant">
            No orders match your filter criteria or search query.
          </p>
          <button
            onClick={() => {
              setStatusFilter("ALL");
              setSearchQuery("");
            }}
            className="px-4 py-2 bg-on-surface text-white font-sans text-xs font-bold uppercase rounded-lg hover:bg-brand transition-colors"
          >
            Clear Search &amp; Filters
          </button>
        </div>
      ) : (
        /* Orders List */
        <div className="space-y-6">
          <h2 className="sr-only">Your Orders</h2>
          {visibleOrders.length === 0 && expiredAttempts.length > 0 ? (
            <div className="p-6 sm:p-8 bg-surface-container-lowest border border-outline-variant/50 rounded-2xl text-center space-y-3">
              <p className="font-headline-sm text-base font-bold text-on-surface uppercase tracking-tight">
                No completed orders yet
              </p>
              <p className="font-body-md text-xs sm:text-sm text-on-surface-variant max-w-md mx-auto">
                Your confirmed and delivered orders will appear here. Expired checkout attempts are collapsed below to keep your order history clean.
              </p>
              <div className="pt-1">
                <Link
                  href="/shop"
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-brand text-white font-sans text-xs uppercase tracking-wider font-bold rounded-lg hover:bg-brand-hover transition-[background-color,transform] duration-150 ease-out active:scale-[0.97]"
                >
                  <span>Browse Shop</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            </div>
          ) : (
            visibleOrders.map((order, index) => renderOrderCard(order, index))
          )}

          {/* VIEW ALL ORDERS BANNER (Visible only when orders > 5 and not in infinite mode) */}
          {canExpandToAll && orders.length > 5 && (
            <m.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              className="mt-8 p-6 sm:p-8 bg-surface-container-lowest border border-on-surface rounded-2xl shadow-sm flex flex-col sm:flex-row items-center justify-between gap-5 text-center sm:text-left"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-center sm:justify-start gap-2">
                  <span className="font-headline-sm text-base sm:text-lg font-bold text-on-surface uppercase tracking-tight">
                    Showing 5 of {primaryOrders.length} orders
                  </span>
                </div>
                <p className="font-body-md text-xs sm:text-sm text-on-surface-variant max-w-md">
                  Load your earlier orders to view complete order details and invoices.
                </p>
              </div>

              <button
                onClick={handleViewAllClick}
                className="w-full sm:w-auto px-6 py-3.5 bg-on-surface hover:bg-brand text-white font-sans text-xs uppercase tracking-wider font-bold rounded-xl transition-all shadow-sm active:scale-98 flex items-center justify-center gap-2 min-h-[44px] shrink-0"
              >
                <span>View All Orders ({primaryOrders.length})</span>
                <ChevronDown className="w-4 h-4" />
              </button>
            </m.div>
          )}

          {/* INFINITE SCROLL SENTINEL & LAZY LOADING INDICATOR (Gated on orders.length > 5) */}
          {isInfiniteMode && orders.length > 5 && (
            <div ref={sentinelRef} className="pt-6 pb-4">
              {isLoadingMore || isLoadingMoreServerOrders ? (
                /* Lazy loading spinner card */
                <div className="p-6 bg-surface-container-lowest border border-outline-variant/40 rounded-2xl shadow-xs flex items-center justify-center gap-3 text-on-surface-variant animate-pulse">
                  <Loader2 className="w-5 h-5 animate-spin text-on-surface" />
                  <span className="font-sans text-xs font-bold uppercase tracking-wider">
                    Loading more orders ({visibleOrders.length} of {activeOrderCount})...
                  </span>
                </div>
              ) : hasMoreOrders || hasMoreServerOrders ? (
                <div className="text-center py-4 flex flex-col items-center gap-3">
                  <span className="font-sans text-xs text-on-surface-variant uppercase tracking-[0.08em]">
                    Showing {visibleOrders.length} of {activeOrderCount} orders
                  </span>
                  {hasMoreServerOrders && (
                    <button
                      type="button"
                      onClick={() => fetchMoreOrders()}
                      className="px-5 py-2.5 bg-surface-container-high hover:bg-surface-container-highest text-on-surface font-sans text-xs font-bold uppercase tracking-wider rounded-xl border border-outline-variant/40 transition-colors cursor-pointer"
                    >
                      Load Older Orders
                    </button>
                  )}
                </div>
              ) : (
                /* All orders loaded message */
                <div className="p-6 bg-surface-container-low/70 border border-outline-variant/30 rounded-2xl text-center space-y-2">
                  <div className="inline-flex items-center gap-1.5 text-emerald-700 font-sans text-xs font-bold uppercase tracking-wider">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>All {primaryOrders.length} Orders Loaded</span>
                  </div>
                  <p className="font-body-md text-xs text-on-surface-variant">
                    You have reached the end of your order history.
                  </p>
                  <div className="pt-2">
                    <button
                      onClick={handleCollapseClick}
                      className="px-4 py-2 border border-outline-variant/60 hover:bg-surface-container font-sans text-xs font-bold uppercase text-neutral-700 rounded-lg transition-colors inline-flex items-center gap-1.5"
                    >
                      <ChevronUp className="w-3.5 h-3.5" />
                      <span>Collapse to Recent 5</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Collapsible Expired Payment Attempts */}
          {expiredAttempts.length > 0 && (
            <div className="pt-2 border-t border-outline-variant/30 space-y-4">
              <button
                type="button"
                onClick={() => setShowExpiredAttempts((prev) => !prev)}
                aria-expanded={showExpiredAttempts}
                className="w-full flex items-center justify-between gap-3 px-4 py-3 bg-surface-container-low border border-outline-variant/40 rounded-xl text-left hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.99] cursor-pointer"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Clock className="w-4 h-4 text-on-surface-variant shrink-0" />
                  <span className="font-sans text-xs font-bold uppercase tracking-wider text-on-surface">
                    Expired Payment Attempts
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-surface-container-high text-on-surface-variant font-sans text-xs font-bold tabular-nums">
                    {expiredAttempts.length}
                  </span>
                </div>
                <span className="inline-flex items-center gap-1 font-sans text-xs font-bold uppercase text-on-surface-variant shrink-0">
                  <span>{showExpiredAttempts ? "Hide" : "Show"}</span>
                  {showExpiredAttempts ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </span>
              </button>

              {showExpiredAttempts && (
                <div className="space-y-4">
                  {expiredAttempts.map((order, index) => renderOrderCard(order, index))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
