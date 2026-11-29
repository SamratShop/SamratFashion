"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { api } from "@/lib/api";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  computeActionChips,
  limitLowStockItems,
} from "@/lib/adminDashboardUtils";
import { fetchAdminPermissions, getFirstAllowedRoute } from "@/lib/adminPermissions";
import {
  CheckCircle2,
  ShoppingCart,
  Truck,
  AlertTriangle,
  Boxes,
  Clock,
  CheckCheck,
  Check,
  Volume2,
  VolumeX,
  X,
  Package,
  Users,
} from "lucide-react";

interface LowStockItem {
  id: string;
  name: string;
  variant?: string;
  size?: string;
  color?: string;
  sku?: string;
  stock: number;
  reorderThreshold: number;
}

interface ServiceHealthStatus {
  database: {
    connected: boolean;
  };
  razorpay: {
    configured: boolean;
    lastWebhookAt: string | null;
  };
  email: {
    configured: boolean;
    provider: string;
    lastEmailSentAt: string | null;
    recentFailures: boolean;
  };
  recoveryScheduler: {
    running: boolean;
    lastRunCompletedAt: string | null;
    status: string;
  };
}

interface PaymentHealthCounts {
  webhooks: {
    processed: number;
    failed: number;
    unresolved?: number;
  };
  attempts: {
    captured: number;
    pending: number;
    failed: number;
  };
}

interface PeriodMetric {
  orders: number;
  revenue: number;
}

interface DashboardPeriods {
  today: PeriodMetric;
  yesterday: PeriodMetric;
  dayBefore: PeriodMetric;
  last7Days: PeriodMetric;
  last30Days: PeriodMetric;
  last365Days: PeriodMetric;
}

interface DashboardMetrics {
  todayOrders?: number;
  todayRevenue?: number;
  periods?: DashboardPeriods;
  totalProducts?: number;
  totalCustomers?: number;
  totalOrders: number;
  pendingOrders: number;
  confirmedOrders: number;
  processingOrders: number;
  shippedOrders: number;
  deliveredOrders: number;
  cancelledOrders: number;
  paidOrders: number;
  failedPayments: number;
  revenue: number;
  lowStockProducts: number;
  lowStockList?: LowStockItem[];
  isTestData?: boolean;
  services?: ServiceHealthStatus;
  paymentHealth?: PaymentHealthCounts;
}

interface RecentOrder {
  _id: string;
  orderNumber: string;
  userId: { name: string; email: string };
  total: number;
  status: string;
  paymentStatus: string;
  createdAt: string;
}

type SalesPreset =
  | "today"
  | "yesterday"
  | "day_before"
  | "last_7_days"
  | "last_30_days"
  | "last_365_days"
  | "custom";

interface SalesRangeResult {
  preset: string;
  granularity?: "hourly" | "daily" | "monthly";
  startDate: string;
  endDate: string;
  paidRevenue: number;
  paidOrders: number;
  totalOrders: number;
  pendingOrders: number;
  confirmedOrders: number;
  processingOrders: number;
  shippedOrders: number;
  deliveredOrders: number;
  cancelledOrders: number;
  failedPayments: number;
  averageOrderValue: number;
  trend?: TrendDayItem[];
}

interface TrendDayItem {
  date: string;
  label: string;
  weekday: string;
  revenue: number;
  orders: number;
}

export default function AdminDashboard() {
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const router = useRouter();
  const [recentOrders, setRecentOrders] = useState<RecentOrder[]>([]);
  const [todayOrdersList, setTodayOrdersList] = useState<RecentOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [greeting, setGreeting] = useState("Good morning");

  // Action strip alert states (fail silent: null means fetch failed or hidden)
  const [failedWebhooksCount, setFailedWebhooksCount] = useState<number | null>(null);
  const [failedEmailsCount, setFailedEmailsCount] = useState<number | null>(null);
  const [reconciliationCheckFailed, setReconciliationCheckFailed] = useState(false);
  const [notificationsCheckFailed, setNotificationsCheckFailed] = useState(false);

  // Sales filter state (Today / Yesterday / Last Week / Last Month / Last Year / Custom)
  const [salesPreset, setSalesPreset] = useState<SalesPreset>("last_30_days");
  const [customStartDate, setCustomStartDate] = useState<string>(() => {
    const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    return new Date(istNow.getTime() - 6 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  });
  const [customEndDate, setCustomEndDate] = useState<string>(() => {
    const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    return istNow.toISOString().slice(0, 10);
  });
  const [salesRangeData, setSalesRangeData] = useState<SalesRangeResult | null>(null);
  const [salesRangeLoading, setSalesRangeLoading] = useState(false);
  const [salesRangeError, setSalesRangeError] = useState("");

  // Live new order alerts
  const [refreshKey, setRefreshKey] = useState(0);
  const [liveOrderToast, setLiveOrderToast] = useState<{ orderNumber: string; total: number } | null>(null);
  const [isSoundMuted, setIsSoundMuted] = useState(false);
  const lastSeenOrderIdRef = useRef<string | null>(null);

  const playOrderChime = useCallback(() => {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      // Tone 1: 587.33 Hz (D5)
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = "sine";
      osc1.frequency.setValueAtTime(587.33, now);
      gain1.gain.setValueAtTime(0.3, now);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start(now);
      osc1.stop(now + 0.3);

      // Tone 2: 880 Hz (A5)
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = "sine";
      osc2.frequency.setValueAtTime(880, now + 0.15);
      gain2.gain.setValueAtTime(0.35, now + 0.15);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
      osc2.connect(gain2);
      gain2.connect(ctx.destination);
      osc2.start(now + 0.15);
      osc2.stop(now + 0.55);
    } catch {
      // Audio playback fails gracefully if browser restricts autoplay before first interaction
    }
  }, []);

  const toggleSoundMute = () => {
    const next = !isSoundMuted;
    setIsSoundMuted(next);
    try {
      localStorage.setItem("admin_order_sound_muted", String(next));
    } catch {}
  };

  useEffect(() => {
    try {
      const savedMute = localStorage.getItem("admin_order_sound_muted");
      if (savedMute !== null) {
        setIsSoundMuted(savedMute === "true");
      }
    } catch {}
  }, []);

  // Live order polling: every 60s, pauses when tab is hidden, immediate check on tab visible
  useEffect(() => {
    let timer: NodeJS.Timeout | null = null;

    const pollOrders = async () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      try {
        const res = await api.get("/admin/orders/poll");
        if (res.data?.success && res.data.data) {
          const { latestOrderId, latestOrderNumber, latestOrderTotal } = res.data.data;
          if (latestOrderId) {
            if (lastSeenOrderIdRef.current === null) {
              lastSeenOrderIdRef.current = latestOrderId;
            } else if (lastSeenOrderIdRef.current !== latestOrderId) {
              lastSeenOrderIdRef.current = latestOrderId;
              setLiveOrderToast({
                orderNumber: latestOrderNumber || "New Order",
                total: latestOrderTotal || 0,
              });
              if (!isSoundMuted) {
                playOrderChime();
              }
              setRefreshKey((k) => k + 1);
            }
          }
        }
      } catch {
        // Fail silently — un-rate-limited endpoint, polling never breaks dashboard
      }
    };

    pollOrders();
    timer = setInterval(pollOrders, 60000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        pollOrders();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isSoundMuted, playOrderChime]);

  useEffect(() => {
    const hour = new Date().getHours();
    if (hour < 12) setGreeting("Good morning");
    else if (hour < 18) setGreeting("Good afternoon");
    else setGreeting("Good evening");
  }, []);

  // Primary data fetch: dashboard metrics + recent orders
  useEffect(() => {
    let active = true;
    const fetchData = async () => {
      try {
        const perms = await fetchAdminPermissions().catch(() => null);
        if (!active) return;
        if (perms && !perms.isSuperAdmin && perms.permissions?.dashboard === "none") {
          const firstRoute = getFirstAllowedRoute(perms);
          if (firstRoute && firstRoute !== "/admin") {
            router.replace(firstRoute);
            return;
          }
          setLoading(false);
          return;
        }

        const [metricsRes, ordersRes] = await Promise.all([
          api.get("/admin/dashboard"),
          api.get("/admin/orders?page=1&limit=20"),
        ]);
        if (!active) return;
        setMetrics(metricsRes.data.data);
        const allFetchedOrders: RecentOrder[] = ordersRes.data.data.items || [];
        setRecentOrders(allFetchedOrders.slice(0, 5));

        // Filter orders created today (Asia/Kolkata IST)
        const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
        const istNow = new Date(Date.now() + IST_OFFSET_MS);
        const istMidnightUtcMs =
          Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), 0, 0, 0, 0) - IST_OFFSET_MS;
        setTodayOrdersList(
          allFetchedOrders.filter((o) => {
            const createdMs = new Date(o.createdAt).getTime();
            return !Number.isNaN(createdMs) && createdMs >= istMidnightUtcMs;
          })
        );
      } catch (err: any) {
        if (active) {
          setError(err.response?.data?.message || "Failed to load dashboard");
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };
    fetchData();
    return () => {
      active = false;
    };
  }, [router, refreshKey]);

  // Action strip & reconciliation data fetch
  useEffect(() => {
    const fetchActionStripData = async () => {
      // 1. Webhook reconciliation
      try {
        const reconRes = await api.get("/admin/payment-reconciliation", { params: { limit: 1 } });
        if (reconRes.data?.success) {
          const summary = reconRes.data.data?.summary;
          const failed = summary?.failedRazorpayWebhooks ?? summary?.unresolvedTotal ?? 0;
          setFailedWebhooksCount(typeof failed === "number" ? failed : 0);
          setReconciliationCheckFailed(false);
        } else {
          setReconciliationCheckFailed(true);
          setFailedWebhooksCount(null);
        }
      } catch {
        setReconciliationCheckFailed(true);
        setFailedWebhooksCount(null);
      }

      // 2. Notification delivery failures
      try {
        const notifRes = await api.get("/admin/notifications", { params: { status: "FAILED", limit: 1 } });
        if (notifRes.data?.success) {
          const total = notifRes.data.data?.pagination?.total ?? 0;
          setFailedEmailsCount(typeof total === "number" ? total : 0);
          setNotificationsCheckFailed(false);
        } else {
          setNotificationsCheckFailed(true);
          setFailedEmailsCount(null);
        }
      } catch {
        setNotificationsCheckFailed(true);
        setFailedEmailsCount(null);
      }
    };

    fetchActionStripData();
  }, []);

  // Sales filter data fetch
  const fetchSalesRange = useCallback(
    async (preset: SalesPreset, startDate?: string, endDate?: string) => {
      if (preset === "custom") {
        if (!startDate || !endDate) {
          setSalesRangeError("Please select both start and end dates.");
          return;
        }
        if (startDate > endDate) {
          setSalesRangeError("Start date cannot be after end date.");
          return;
        }
      }
      setSalesRangeError("");
      setSalesRangeLoading(true);
      try {
        const params: Record<string, string> = { preset };
        if (preset === "custom" && startDate && endDate) {
          params.startDate = startDate;
          params.endDate = endDate;
        }
        const res = await api.get("/admin/dashboard/sales", { params });
        if (res.data?.success && res.data.data) {
          setSalesRangeData(res.data.data);
        }
      } catch (err: any) {
        setSalesRangeError(err.response?.data?.message || "Could not load sales for selected dates.");
      } finally {
        setSalesRangeLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (salesPreset !== "custom") {
      fetchSalesRange(salesPreset);
    }
  }, [salesPreset, fetchSalesRange, refreshKey]);

  const getPaymentBadge = (status: string) => {
    switch (status) {
      case "PAID": return "bg-emerald-50 text-emerald-800 border border-emerald-300 font-bold";
      case "FAILED": return "bg-red-50 text-red-700 border border-red-300 font-bold";
      default: return "bg-neutral-100 text-neutral-800 border border-neutral-300 font-medium";
    }
  };

  const getOrderBadge = (status: string) => {
    switch (status?.toUpperCase()) {
      case "DELIVERED":
        return "bg-emerald-50 text-emerald-800 border border-emerald-300 font-bold";
      case "SHIPPED":
      case "CONFIRMED":
      case "PROCESSING":
        return "bg-blue-50 text-blue-800 border border-blue-300 font-bold";
      case "PENDING":
        return "bg-amber-50 text-amber-800 border border-amber-300 font-medium";
      case "CANCELLED":
      case "EXPIRED":
        return "bg-red-50 text-red-700 border border-red-300 font-bold";
      default:
        return "bg-neutral-100 text-neutral-800 border border-neutral-300 font-medium";
    }
  };

  const getPlainOrderStatus = (status: string, paymentStatus?: string) => {
    if (paymentStatus?.toUpperCase() === "FAILED") return "Payment Failed";
    switch (status?.toUpperCase()) {
      case "PENDING":
        return "Waiting";
      case "CONFIRMED":
        return "Confirmed";
      case "PROCESSING":
        return "Packing";
      case "SHIPPED":
        return "Shipped";
      case "DELIVERED":
        return "Delivered";
      case "CANCELLED":
        return "Cancelled";
      case "EXPIRED":
        return "Expired";
      default:
        return status || "Unknown";
    }
  };

  const getPlainPaymentStatus = (status: string) => {
    switch (status?.toUpperCase()) {
      case "PAID":
        return "Paid";
      case "FAILED":
        return "Payment Failed";
      case "REFUNDED":
        return "Refunded";
      default:
        return "Unpaid";
    }
  };

  const getPlainActionChipLabel = (chip: { id: string; count: number; label: string }) => {
    switch (chip.id) {
      case "payments":
        return `${chip.count} payment${chip.count === 1 ? "" : "s"} failed — customer${chip.count === 1 ? "" : "s"} did not pay`;
      case "lowStock":
        return `${chip.count} product${chip.count === 1 ? "" : "s"} running low on stock`;
      case "webhooks":
        return `${chip.count} payment update${chip.count === 1 ? "" : "s"} need a check`;
      case "emails":
        return `${chip.count} order email${chip.count === 1 ? "" : "s"} failed to send`;
      case "healthChecksUnavailable":
        return "Some system checks could not load";
      default:
        return chip.label;
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-6 sm:gap-10 animate-pulse">
        {/* Loading skeleton */}
        <div className="h-16 bg-surface-container-low rounded-xl" />
        <div className="h-12 bg-surface-container-low rounded-xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6">
          {[1, 2, 3, 4].map(i => (
            <div key={i} className="h-32 bg-surface-container-low rounded-xl" />
          ))}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="h-64 bg-surface-container-low rounded-xl" />
          <div className="h-64 bg-surface-container-low rounded-xl" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[300px] gap-4 p-6 bg-surface border border-outline-variant rounded-xl text-center">
        <span className="material-symbols-outlined text-error text-[48px]">error_outline</span>
        <p className="font-body-md text-body-md text-error max-w-md">{error}</p>
        <button
          onClick={() => window.location.reload()}
          className="min-h-[44px] px-6 py-2.5 bg-primary text-on-primary font-label-caps text-label-caps rounded-lg hover:opacity-90 transition-opacity cursor-pointer"
        >
          Try Again
        </button>
      </div>
    );
  }

  if (!metrics) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[400px] gap-4 p-8 bg-surface border border-outline-variant rounded-xl text-center max-w-lg mx-auto">
        <span className="material-symbols-outlined text-neutral-500 text-[48px]">shield</span>
        <h2 className="font-bold text-lg text-on-surface">No Dashboard Access</h2>
        <p className="font-body-sm text-neutral-600">
          Your staff account does not have access to view dashboard metrics. Please select an allowed module from the navigation sidebar or contact your store owner.
        </p>
      </div>
    );
  }

  const chartSource = salesRangeData ?? metrics;

  // Exact Donut Chart metrics (including Failed Payments, synced to active filter)
  const totalOrders = chartSource.totalOrders || 0;
  const deliveredCount = chartSource.deliveredOrders || 0;
  const inProgressCount =
    (chartSource.confirmedOrders || 0) +
    (chartSource.processingOrders || 0) +
    (chartSource.shippedOrders || 0);
  const pendingCount = chartSource.pendingOrders || 0;
  const cancelledCount = chartSource.cancelledOrders || 0;
  const failedCount = chartSource.failedPayments || 0;

  const donutTotal = Math.max(
    totalOrders,
    deliveredCount + inProgressCount + pendingCount + cancelledCount + failedCount
  );

  const donutDeliveredPct = donutTotal > 0 ? Math.round((deliveredCount / donutTotal) * 100) : 0;
  const donutInProgressPct = donutTotal > 0 ? Math.round((inProgressCount / donutTotal) * 100) : 0;
  const donutPendingPct = donutTotal > 0 ? Math.round((pendingCount / donutTotal) * 100) : 0;
  const donutCancelledPct = donutTotal > 0 ? Math.round((cancelledCount / donutTotal) * 100) : 0;
  const donutFailedPct = donutTotal > 0 ? Math.round((failedCount / donutTotal) * 100) : 0;

  // Cumulative percentage stops for exact conic-gradient
  const stopDelivered = donutTotal > 0 ? (deliveredCount / donutTotal) * 100 : 0;
  const stopInProgress = stopDelivered + (donutTotal > 0 ? (inProgressCount / donutTotal) * 100 : 0);
  const stopPending = stopInProgress + (donutTotal > 0 ? (pendingCount / donutTotal) * 100 : 0);
  const stopCancelled = stopPending + (donutTotal > 0 ? (cancelledCount / donutTotal) * 100 : 0);
  const stopFailed = stopCancelled + (donutTotal > 0 ? (failedCount / donutTotal) * 100 : 0);

  const donutBackground = donutTotal === 0
    ? "conic-gradient(var(--color-outline-variant, #e4e4e7) 0% 100%)"
    : `conic-gradient(#059669 0% ${stopDelivered}%, #2563eb ${stopDelivered}% ${stopInProgress}%, #f59e0b ${stopInProgress}% ${stopPending}%, #64748b ${stopPending}% ${stopCancelled}%, #dc2626 ${stopCancelled}% ${stopFailed}%, var(--color-outline-variant, #e4e4e7) ${stopFailed}% 100%)`;

  // Compute Action Strip chips using authoritative helper
  const chips = computeActionChips({
    failedWebhooks: failedWebhooksCount,
    failedPayments: metrics.failedPayments,
    failedEmails: failedEmailsCount,
    lowStockProducts: metrics.lowStockProducts,
    reconciliationCheckFailed,
    notificationsCheckFailed,
  });

  // Today vs Yesterday comparison (paid revenue)
  const todayPaidRev = metrics.periods?.today?.revenue ?? metrics.todayRevenue ?? 0;
  const yesterdayPaidRev = metrics.periods?.yesterday?.revenue ?? 0;
  const revDiff = todayPaidRev - yesterdayPaidRev;
  const todayVsYesterdayText =
    revDiff > 0
      ? `₹${revDiff.toLocaleString("en-IN")} more than yesterday`
      : revDiff < 0
        ? `₹${Math.abs(revDiff).toLocaleString("en-IN")} less than yesterday`
        : "Same as yesterday";

  const periodColumns = [
    {
      key: "today",
      label: "Today",
      orders: metrics.periods?.today?.orders ?? 0,
      revenue: metrics.periods?.today?.revenue ?? metrics.todayRevenue ?? 0,
    },
    {
      key: "yesterday",
      label: "Yesterday",
      orders: metrics.periods?.yesterday?.orders ?? 0,
      revenue: metrics.periods?.yesterday?.revenue ?? 0,
    },
    {
      key: "dayBefore",
      label: "Day Before",
      orders: metrics.periods?.dayBefore?.orders ?? 0,
      revenue: metrics.periods?.dayBefore?.revenue ?? 0,
    },
    {
      key: "last7Days",
      label: "Last 7 Days",
      orders: metrics.periods?.last7Days?.orders ?? 0,
      revenue: metrics.periods?.last7Days?.revenue ?? 0,
    },
    {
      key: "last30Days",
      label: "Last 30 Days",
      orders: metrics.periods?.last30Days?.orders ?? 0,
      revenue: metrics.periods?.last30Days?.revenue ?? 0,
    },
    {
      key: "last365Days",
      label: "Last 365 Days",
      orders: metrics.periods?.last365Days?.orders ?? 0,
      revenue: metrics.periods?.last365Days?.revenue ?? 0,
    },
  ];

  // Trend chart metrics (synced to active filter)
  const activeTrendData = salesRangeData?.trend ?? [];
  const activeTrendGranularity = salesRangeData?.granularity ?? "daily";
  const maxTrendRevenue = Math.max(1, ...activeTrendData.map(t => t.revenue));

  const presetLabelMap: Record<SalesPreset, string> = {
    today: "Today",
    yesterday: "Yesterday",
    day_before: "Day Before",
    last_7_days: "Last 7 Days",
    last_30_days: "Last 30 Days",
    last_365_days: "Last Year",
    custom: "Custom Range",
  };
  const activeFilterLabel = presetLabelMap[salesPreset] || "Selected Period";

  return (
    <div className="flex flex-col gap-6 sm:gap-8 lg:gap-10">
      {/* 6. Honest Test-Data Banner */}
      {metrics.isTestData && (
        <section aria-label="Test data notice" className="flex items-center gap-3 px-4 py-3 bg-amber-500/10 border border-amber-500/30 text-amber-900 dark:text-amber-200 rounded-xl text-xs sm:text-sm font-medium">
          <span className="material-symbols-outlined text-[20px] text-amber-600 shrink-0">science</span>
          <div className="flex-1">
            <span className="font-bold">Test data environment:</span> Payment gateway is running in test mode — no live customer transactions yet.
          </div>
        </section>
      )}

      {/* Header & Quick Actions Row */}
      <section className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 border-b border-outline-variant/20 pb-5">
        <div className="flex items-start justify-between w-full lg:w-auto gap-3">
          <div className="flex flex-col gap-1">
            <h1 className="text-xl sm:text-2xl font-bold text-on-surface tracking-[-0.02em]">
              {greeting}
            </h1>
            <p className="font-body-sm text-xs sm:text-sm text-on-surface-variant flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[15px]">calendar_today</span>
              {new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" })}
            </p>
          </div>
          <button
            type="button"
            onClick={toggleSoundMute}
            title={isSoundMuted ? "Order alert sound is off (click to turn on)" : "Order alert sound is on (click to mute)"}
            aria-label={isSoundMuted ? "Unmute new order alert sound" : "Mute new order alert sound"}
            className={`min-h-[40px] min-w-[40px] p-2 rounded-lg border border-outline-variant/60 transition-colors active:scale-[0.97] flex items-center justify-center cursor-pointer shrink-0 ${
              isSoundMuted
                ? "bg-surface text-neutral-400 hover:text-on-surface"
                : "bg-surface-container-low text-primary hover:border-primary"
            }`}
          >
            {isSoundMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
        </div>

        {/* Quick Actions (min 44px tap targets on touch) */}
        <div className="flex flex-wrap gap-2 w-full lg:w-auto">
          <Link
            href="/admin/products/new"
            className="min-h-[44px] px-3.5 py-2 bg-neutral-900 text-white text-xs font-semibold rounded-lg hover:bg-neutral-800 transition-colors active:scale-[0.97] flex items-center gap-1.5 shadow-xs"
          >
            <span className="material-symbols-outlined text-[16px]">add_box</span> Add Product
          </Link>
          <Link
            href="/admin/orders"
            className="min-h-[44px] px-3.5 py-2 bg-surface border border-outline-variant hover:border-primary text-on-surface text-xs font-semibold rounded-lg transition-colors active:scale-[0.97] flex items-center gap-1.5"
          >
            <span className="material-symbols-outlined text-[16px]">shopping_bag</span> Orders
          </Link>
          <Link
            href="/admin/invoices"
            className="min-h-[44px] px-3.5 py-2 bg-surface border border-outline-variant hover:border-primary text-on-surface text-xs font-semibold rounded-lg transition-colors active:scale-[0.97] flex items-center gap-1.5"
          >
            <span className="material-symbols-outlined text-[16px]">receipt_long</span> Invoices
          </Link>
          <Link
            href="/admin/system-health"
            className="min-h-[44px] px-3.5 py-2 bg-surface border border-outline-variant hover:border-primary text-on-surface text-xs font-semibold rounded-lg transition-colors active:scale-[0.97] flex items-center gap-1.5"
          >
            <span className="material-symbols-outlined text-[16px]">monitor_heart</span> System Health
          </Link>
        </div>
      </section>

      {/* Today Hero */}
      <section aria-label="Today summary" className="bg-surface border border-outline-variant rounded-2xl p-5 sm:p-7 flex flex-col gap-5 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-neutral-900 text-white shrink-0">
              <span className="material-symbols-outlined text-[18px]">today</span>
            </span>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-on-surface tracking-[-0.02em]">
                Today in your shop
              </h2>
              <p className="text-xs text-on-surface-variant">
                {new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })} · India Time
              </p>
            </div>
          </div>
          <Link
            href="/admin/orders"
            className="min-h-[40px] px-3 py-1.5 text-xs font-semibold text-primary hover:underline inline-flex items-center gap-1 self-start sm:self-auto"
          >
            <span>See all orders</span>
            <span className="material-symbols-outlined text-[15px]">arrow_forward</span>
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-8 pt-1">
          <div className="flex flex-col gap-1 p-4 rounded-xl bg-surface-container-low border border-outline-variant/40">
            <span className="text-xs font-medium text-on-surface-variant">Today&apos;s Revenue (Paid)</span>
            <div className="text-3xl sm:text-4xl font-black text-on-surface tracking-[-0.02em] tabular-nums">
              ₹{(metrics.todayRevenue ?? 0).toLocaleString("en-IN")}
            </div>
            <p className={`text-xs sm:text-sm font-medium mt-1 tabular-nums ${
              revDiff > 0 ? "text-emerald-700" : revDiff < 0 ? "text-amber-700" : "text-on-surface-variant"
            }`}>
              {todayVsYesterdayText}
            </p>
          </div>

          <div className="flex flex-col gap-1 p-4 rounded-xl bg-surface-container-low border border-outline-variant/40">
            <span className="text-xs font-medium text-on-surface-variant">Today&apos;s Orders</span>
            <div className="text-3xl sm:text-4xl font-black text-on-surface tracking-[-0.02em] tabular-nums">
              {(metrics.todayOrders ?? 0).toLocaleString()}
            </div>
            <p className="text-xs sm:text-sm text-on-surface-variant mt-1 tabular-nums">
              {(metrics.periods?.today?.orders ?? 0)} paid order{(metrics.periods?.today?.orders ?? 0) === 1 ? "" : "s"} today
            </p>
          </div>
        </div>
      </section>

      {/* "Action Needed" Strip — Plain Language */}
      <section aria-label="Action items strip" className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-on-surface-variant">
            Action Needed
          </span>
          {chips.length > 0 && (
            <span className="text-xs font-medium text-on-surface-variant tabular-nums">
              {chips.length} item{chips.length === 1 ? "" : "s"} {chips.length === 1 ? "requires" : "require"} attention
            </span>
          )}
        </div>

        {/* Horizontal scrollable row on mobile (<640px), wrapping on desktop */}
        <div className="flex items-center gap-2.5 overflow-x-auto pb-1.5 pt-0.5 scrollbar-none sm:flex-wrap sm:overflow-visible">
          {chips.length === 0 ? (
            <div className="min-h-[44px] px-4 py-2.5 bg-emerald-50 text-emerald-900 border border-emerald-300 rounded-xl inline-flex items-center gap-2 text-xs font-semibold shrink-0 shadow-2xs">
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>All caught up — nothing urgent right now</span>
            </div>
          ) : (
            chips.map((chip) => {
              const isRed = chip.severity === "red";
              return (
                <Link
                  key={chip.id}
                  href={chip.href}
                  className={`min-h-[44px] px-3.5 py-2 rounded-xl inline-flex items-center gap-2 text-xs font-semibold transition-colors active:scale-[0.97] shadow-2xs shrink-0 border focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${
                    isRed
                      ? "bg-red-50 hover:bg-red-100/90 text-red-800 border-red-300"
                      : "bg-amber-50 hover:bg-amber-100/90 text-amber-900 border-amber-300"
                  }`}
                >
                  <span
                    className={`material-symbols-outlined text-[18px] shrink-0 ${
                      isRed ? "text-red-600" : "text-amber-600"
                    }`}
                  >
                    {chip.icon}
                  </span>
                  <span>{getPlainActionChipLabel(chip)}</span>
                  <span className="material-symbols-outlined text-[14px] opacity-70 shrink-0">arrow_forward</span>
                </Link>
              );
            })
          )}
        </div>
      </section>

      {/* Primary KPI Row: 5 headline cards (Store overview) */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3 sm:gap-4">
        {/* KPI Card 1: Total Orders */}
        <Link
          href="/admin/orders"
          className="bg-surface border border-outline-variant hover:border-primary rounded-xl p-5 flex flex-col justify-between gap-3 transition-colors active:scale-[0.98]"
        >
          <div className="flex justify-between items-start gap-2">
            <span className="text-xs font-semibold text-on-surface-variant">Total Orders</span>
            <div className="p-1.5 rounded-md bg-neutral-100 border border-neutral-200 text-neutral-800 flex items-center justify-center shrink-0">
              <ShoppingCart className="w-4 h-4" />
            </div>
          </div>
          <div>
            <div className="text-2xl font-bold text-on-surface tracking-tight truncate tabular-nums">
              {metrics.totalOrders.toLocaleString()}
            </div>
            <div className="flex items-center gap-1.5 mt-1.5 text-on-surface-variant text-xs">
              <Clock className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
              <span>All time</span>
            </div>
          </div>
        </Link>

        {/* KPI Card 3: Pending Orders */}
        <Link
          href="/admin/orders?status=PENDING"
          className="bg-surface border border-outline-variant hover:border-primary rounded-xl p-5 flex flex-col justify-between gap-3 transition-colors active:scale-[0.98]"
        >
          <div className="flex justify-between items-start gap-2">
            <span className="text-xs font-semibold text-on-surface-variant">Pending Orders</span>
            <div className={`p-1.5 rounded-md flex items-center justify-center shrink-0 ${
              metrics.pendingOrders === 0
                ? "text-emerald-800 bg-emerald-100 border border-emerald-200"
                : "text-amber-800 bg-amber-100 border border-amber-200"
            }`}>
              {metrics.pendingOrders === 0 ? (
                <CheckCircle2 className="w-4 h-4" />
              ) : (
                <Truck className="w-4 h-4" />
              )}
            </div>
          </div>
          <div>
            {metrics.pendingOrders === 0 ? (
              <div className="flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                <span className="text-base font-bold text-emerald-800 whitespace-nowrap">All caught up</span>
              </div>
            ) : (
              <div className="text-2xl font-bold text-on-surface tracking-tight truncate tabular-nums">
                {metrics.pendingOrders}
              </div>
            )}
            <div className={`flex items-center gap-1.5 mt-1.5 text-xs ${
              metrics.pendingOrders === 0 ? "text-emerald-800 font-medium" : "text-amber-800 font-medium"
            }`}>
              {metrics.pendingOrders === 0 ? (
                <CheckCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
              ) : (
                <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
              )}
              <span>{metrics.pendingOrders === 0 ? "No pending orders" : "Needs packing"}</span>
            </div>
          </div>
        </Link>

        {/* KPI Card 4: Low Stock Alerts */}
        <Link
          href="/admin/inventory"
          className="bg-surface border border-outline-variant hover:border-primary rounded-xl p-5 flex flex-col justify-between gap-3 transition-colors active:scale-[0.98]"
        >
          <div className="flex justify-between items-start gap-2">
            <span className="text-xs font-semibold text-on-surface-variant">Low Stock</span>
            <div className={`p-1.5 rounded-md flex items-center justify-center shrink-0 ${
              metrics.lowStockProducts > 0
                ? "text-red-700 bg-red-100 border border-red-200"
                : "text-neutral-700 bg-neutral-100 border border-neutral-200"
            }`}>
              {metrics.lowStockProducts > 0 ? (
                <AlertTriangle className="w-4 h-4" />
              ) : (
                <Boxes className="w-4 h-4" />
              )}
            </div>
          </div>
          <div>
            <div className={`text-2xl font-bold tracking-tight truncate tabular-nums ${
              metrics.lowStockProducts > 0 ? "text-red-600" : "text-on-surface"
            }`}>
              {metrics.lowStockProducts}
            </div>
            <div className={`flex items-center gap-1.5 mt-1.5 text-xs ${
              metrics.lowStockProducts > 0 ? "text-red-600 font-medium" : "text-on-surface-variant"
            }`}>
              {metrics.lowStockProducts > 0 ? (
                <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" />
              ) : (
                <Check className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
              )}
              <span>{metrics.lowStockProducts > 0 ? "Items running low" : "All stocked up"}</span>
            </div>
          </div>
        </Link>

        {/* KPI Card 5: Total Products */}
        <Link
          href="/admin/products"
          className="bg-surface border border-outline-variant hover:border-primary rounded-xl p-5 flex flex-col justify-between gap-3 transition-colors active:scale-[0.98]"
        >
          <div className="flex justify-between items-start gap-2">
            <span className="text-xs font-semibold text-on-surface-variant">Total Products</span>
            <div className="p-1.5 rounded-md bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center shrink-0">
              <Package className="w-4 h-4" />
            </div>
          </div>
          <div>
            <div className="text-2xl font-bold text-on-surface tracking-tight truncate tabular-nums">
              {(metrics.totalProducts ?? 0).toLocaleString()}
            </div>
            <div className="flex items-center gap-1.5 mt-1.5 text-on-surface-variant text-xs">
              <span>Active products</span>
            </div>
          </div>
        </Link>

        {/* KPI Card 6: Total Customers */}
        <Link
          href="/admin/customers"
          className="bg-surface border border-outline-variant hover:border-primary rounded-xl p-5 flex flex-col justify-between gap-3 transition-colors active:scale-[0.98]"
        >
          <div className="flex justify-between items-start gap-2">
            <span className="text-xs font-semibold text-on-surface-variant">Total Customers</span>
            <div className="p-1.5 rounded-md bg-violet-50 border border-violet-200 text-violet-700 flex items-center justify-center shrink-0">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <div>
            <div className="text-2xl font-bold text-on-surface tracking-tight truncate tabular-nums">
              {(metrics.totalCustomers ?? 0).toLocaleString()}
            </div>
            <div className="flex items-center gap-1.5 mt-1.5 text-on-surface-variant text-xs">
              <span>Registered buyers</span>
            </div>
          </div>
        </Link>
      </section>

      {/* Time Comparison, Interactive Sales Filter & Filter-Synced Charts */}
      <section aria-label="Sales across time periods" className="bg-surface border border-outline-variant rounded-xl p-4 sm:p-6 flex flex-col gap-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-on-surface tracking-[-0.02em]">
              Sales &amp; Charts
            </h2>
            <p className="text-xs text-on-surface-variant">
              Click any period card below or pick a custom date range — summary and charts update together
            </p>
          </div>

          <button
            type="button"
            onClick={() => setSalesPreset("custom")}
            className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors active:scale-[0.97] cursor-pointer self-start sm:self-auto shrink-0 ${
              salesPreset === "custom"
                ? "bg-neutral-900 text-white border-neutral-900"
                : "bg-surface-container-low text-on-surface border-outline-variant/60 hover:border-primary"
            }`}
          >
            Custom Range
          </button>
        </div>

        {/* Custom Date Range Picker */}
        {salesPreset === "custom" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              fetchSalesRange("custom", customStartDate, customEndDate);
            }}
            className="flex flex-wrap items-end gap-3 p-3.5 rounded-xl bg-surface-container-low border border-outline-variant/50"
          >
            <div className="flex flex-col gap-1">
              <label htmlFor="sales-start-date" className="text-xs font-medium text-on-surface-variant">
                From date
              </label>
              <input
                id="sales-start-date"
                type="date"
                value={customStartDate}
                max={customEndDate || undefined}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="min-h-[40px] px-3 py-1.5 rounded-lg border border-outline-variant bg-surface text-sm text-on-surface focus:outline-none focus:border-primary"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="sales-end-date" className="text-xs font-medium text-on-surface-variant">
                To date
              </label>
              <input
                id="sales-end-date"
                type="date"
                value={customEndDate}
                min={customStartDate || undefined}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="min-h-[40px] px-3 py-1.5 rounded-lg border border-outline-variant bg-surface text-sm text-on-surface focus:outline-none focus:border-primary"
              />
            </div>
            <button
              type="submit"
              disabled={salesRangeLoading}
              className="min-h-[40px] px-4 py-2 rounded-lg bg-neutral-900 text-white text-xs font-semibold hover:bg-neutral-800 transition-colors active:scale-[0.97] disabled:opacity-50 cursor-pointer"
            >
              {salesRangeLoading ? "Checking..." : "Show Sales"}
            </button>
            {salesRangeError && (
              <p className="text-xs font-medium text-red-600 w-full">{salesRangeError}</p>
            )}
          </form>
        )}

        {/* 6 Quick Comparison Cards (clickable) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {periodColumns.map((col) => {
            const colPresetMap: Record<string, SalesPreset> = {
              today: "today",
              yesterday: "yesterday",
              dayBefore: "day_before",
              last7Days: "last_7_days",
              last30Days: "last_30_days",
              last365Days: "last_365_days",
            };
            const targetPreset = colPresetMap[col.key] || "today";
            const isSelected = salesPreset === targetPreset;
            return (
              <button
                key={col.key}
                type="button"
                onClick={() => setSalesPreset(targetPreset)}
                className={`text-left rounded-xl p-3.5 border flex flex-col gap-1 transition-colors active:scale-[0.98] cursor-pointer ${
                  isSelected
                    ? "bg-surface border-neutral-900 ring-1 ring-neutral-900 text-on-surface"
                    : "bg-surface-container-low border-outline-variant/50 text-on-surface hover:border-primary"
                }`}
              >
                <span className="text-xs font-medium text-on-surface-variant">
                  {col.label}
                </span>
                <span className="text-lg sm:text-xl font-bold tracking-tight tabular-nums">
                  ₹{col.revenue.toLocaleString("en-IN")}
                </span>
                <span className="text-xs tabular-nums text-on-surface-variant">
                  {col.orders.toLocaleString()} {col.orders === 1 ? "order" : "orders"}
                </span>
              </button>
            );
          })}
        </div>

        {/* Selected Period Summary */}
        {(() => {
          const presetKeyMap: Record<string, { revenue: number; orders: number }> = {
            today: {
              revenue: metrics.periods?.today?.revenue ?? metrics.todayRevenue ?? 0,
              orders: metrics.periods?.today?.orders ?? 0,
            },
            yesterday: {
              revenue: metrics.periods?.yesterday?.revenue ?? 0,
              orders: metrics.periods?.yesterday?.orders ?? 0,
            },
            day_before: {
              revenue: metrics.periods?.dayBefore?.revenue ?? 0,
              orders: metrics.periods?.dayBefore?.orders ?? 0,
            },
            last_7_days: {
              revenue: metrics.periods?.last7Days?.revenue ?? 0,
              orders: metrics.periods?.last7Days?.orders ?? 0,
            },
            last_30_days: {
              revenue: metrics.periods?.last30Days?.revenue ?? 0,
              orders: metrics.periods?.last30Days?.orders ?? 0,
            },
            last_365_days: {
              revenue: metrics.periods?.last365Days?.revenue ?? 0,
              orders: metrics.periods?.last365Days?.orders ?? 0,
            },
          };
          const fallback = presetKeyMap[salesPreset] || { revenue: 0, orders: 0 };
          const matchesCurrentPreset = salesRangeData && salesRangeData.preset === salesPreset;
          const activeRevenue = matchesCurrentPreset ? salesRangeData.paidRevenue : fallback.revenue;
          const activePaidOrders = matchesCurrentPreset ? salesRangeData.paidOrders : fallback.orders;
          const activeTotalOrders = matchesCurrentPreset ? salesRangeData.totalOrders : fallback.orders;
          const activeAvg = matchesCurrentPreset
            ? salesRangeData.averageOrderValue
            : activePaidOrders > 0
              ? Math.round(activeRevenue / activePaidOrders)
              : 0;
          const activeRangeText = matchesCurrentPreset
            ? salesRangeData.startDate === salesRangeData.endDate
              ? salesRangeData.startDate
              : `${salesRangeData.startDate} to ${salesRangeData.endDate}`
            : null;

          return (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-4 rounded-xl bg-neutral-900 text-white">
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-neutral-300">
                  Paid Sales {activeRangeText ? `(${activeRangeText})` : ""}
                </span>
                <span className="text-xl sm:text-2xl font-bold tabular-nums">
                  {salesRangeLoading ? "..." : `₹${activeRevenue.toLocaleString("en-IN")}`}
                </span>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-neutral-300">Paid Orders</span>
                <span className="text-xl sm:text-2xl font-bold tabular-nums">
                  {salesRangeLoading ? "..." : activePaidOrders.toLocaleString()}
                </span>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-neutral-300">Avg. Order Value</span>
                <span className="text-xl sm:text-2xl font-bold tabular-nums">
                  {salesRangeLoading ? "..." : `₹${activeAvg.toLocaleString("en-IN")}`}
                </span>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-neutral-300">Total Orders Placed</span>
                <span className="text-xl sm:text-2xl font-bold tabular-nums">
                  {salesRangeLoading ? "..." : activeTotalOrders.toLocaleString()}
                </span>
              </div>
            </div>
          );
        })()}

        {/* Revenue Over Time (Synced to Selected Filter) */}
        <div className="pt-2 border-t border-outline-variant/30 flex flex-col gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-primary text-[20px]">show_chart</span>
                <h3 className="font-headline-sm text-base font-bold text-on-surface">
                  Revenue Over Time ({activeFilterLabel})
                </h3>
              </div>
              <p className="font-body-sm text-xs text-on-surface-variant mt-0.5">
                Paid order revenue breakdown for the selected period
              </p>
            </div>
            <span className="text-xs font-medium text-on-surface-variant bg-surface-container-low px-2.5 py-1 rounded-md border border-outline-variant/40 self-start sm:self-auto">
              {activeTrendGranularity === "hourly"
                ? "Hourly breakdown"
                : activeTrendGranularity === "monthly"
                  ? "Monthly breakdown"
                  : "Daily breakdown"}
            </span>
          </div>

          <div className="w-full flex flex-col gap-2">
            <div className="h-44 sm:h-52 w-full relative flex items-end justify-between gap-1 pt-6 border-b border-outline-variant pb-2">
              {salesRangeLoading ? (
                <div className="absolute inset-0 flex items-center justify-center bg-surface/50">
                  <span className="font-mono text-xs text-on-surface-variant animate-pulse">Updating chart...</span>
                </div>
              ) : activeTrendData.length === 0 ? (
                <div className="absolute inset-0 flex items-center justify-center">
                  <span className="font-mono text-xs text-on-surface-variant">No order data for selected period</span>
                </div>
              ) : (
                <div className="w-full flex justify-between items-end h-full gap-1 group">
                  {activeTrendData.map((item) => {
                    const barHeightPct = Math.max(item.revenue > 0 ? 8 : 2, Math.round((item.revenue / maxTrendRevenue) * 100));
                    return (
                      <div
                        key={item.date}
                        className="flex-1 flex flex-col items-center justify-end h-full relative group/bar min-w-0"
                      >
                        <div className="absolute bottom-full mb-1 hidden group-hover/bar:flex flex-col items-center z-20 pointer-events-none">
                          <div className="bg-neutral-900 text-white text-[10px] font-mono rounded px-2 py-1 shadow-lg whitespace-nowrap">
                            <p className="font-bold">{item.label}</p>
                            <p>₹{item.revenue.toLocaleString("en-IN")}</p>
                            <p>{item.orders} order{item.orders === 1 ? "" : "s"}</p>
                          </div>
                        </div>

                        <div
                          className={`w-full rounded-t-sm transition-colors duration-200 ${
                            item.revenue > 0
                              ? "bg-primary/80 hover:bg-primary group-hover/bar:bg-primary"
                              : "bg-surface-container-high hover:bg-outline-variant/60"
                          }`}
                          style={{ height: `${barHeightPct}%` }}
                          title={`${item.label}: ₹${item.revenue.toLocaleString("en-IN")} (${item.orders} order${item.orders === 1 ? "" : "s"})`}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex justify-between text-[10px] font-label-caps text-outline px-1">
              {activeTrendData.length <= 12 ? (
                activeTrendData.map((item) => (
                  <span key={item.date} className="truncate max-w-[54px] text-center">
                    {activeTrendGranularity === "daily" ? (item.weekday || item.label) : item.label}
                  </span>
                ))
              ) : (
                activeTrendData
                  .filter((_, idx) => idx % Math.ceil(activeTrendData.length / 6) === 0 || idx === activeTrendData.length - 1)
                  .map((item) => (
                    <span key={item.date} className="text-center">
                      {item.label}
                    </span>
                  ))
              )}
            </div>
          </div>
        </div>

        {/* Order Status Overview & Orders Donut (Synced to Selected Filter) */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 pt-2 border-t border-outline-variant/30">
          <div className="lg:col-span-2 flex flex-col gap-4">
            <div className="flex justify-between items-center">
              <h3 className="font-headline-sm text-base font-bold text-on-surface">
                Order Status Overview ({activeFilterLabel})
              </h3>
            </div>
            <div className="h-44 w-full relative flex items-end justify-between gap-2 pt-8 border-b border-outline-variant pb-2">
              <div className="absolute left-0 top-0 bottom-0 flex flex-col justify-between text-[10px] font-label-caps text-outline pb-2 w-8 tabular-nums">
                <span>{Math.max(chartSource.totalOrders, 1)}</span>
                <span>{Math.round(chartSource.totalOrders * 0.75)}</span>
                <span>{Math.round(chartSource.totalOrders * 0.5)}</span>
                <span>{Math.round(chartSource.totalOrders * 0.25)}</span>
                <span>0</span>
              </div>
              <div className="absolute left-8 right-0 top-2 h-px bg-outline-variant/30"></div>
              <div className="absolute left-8 right-0 top-1/4 h-px bg-outline-variant/30"></div>
              <div className="absolute left-8 right-0 top-1/2 h-px bg-outline-variant/30"></div>
              <div className="absolute left-8 right-0 top-3/4 h-px bg-outline-variant/30"></div>
              <div className="ml-10 w-full flex justify-between items-end h-full px-2 gap-1 group">
                {[
                  { label: "Pending", value: chartSource.pendingOrders, color: "bg-secondary/40 hover:bg-secondary" },
                  { label: "Confirmed", value: chartSource.confirmedOrders, color: "bg-primary/30 hover:bg-primary/60" },
                  { label: "Processing", value: chartSource.processingOrders, color: "bg-primary/50 hover:bg-primary/80" },
                  { label: "Shipped", value: chartSource.shippedOrders, color: "bg-primary/70 hover:bg-primary" },
                  { label: "Delivered", value: chartSource.deliveredOrders, color: "bg-primary hover:bg-primary/80" },
                  { label: "Cancelled", value: chartSource.cancelledOrders, color: "bg-error/40 hover:bg-error" },
                  { label: "Failed Pay", value: chartSource.failedPayments, color: "bg-error-container hover:bg-error/30" },
                ].map((bar, i) => (
                  <div
                    key={i}
                    className={`flex-1 ${bar.color} transition-colors rounded-t-sm relative`}
                    style={{ height: `${Math.max(4, (bar.value / Math.max(chartSource.totalOrders, 1)) * 100)}%` }}
                    title={`${bar.label}: ${bar.value}`}
                  />
                ))}
              </div>
            </div>
            <div className="grid grid-cols-7 pl-10 pr-2 gap-1 text-[10px] sm:text-xs font-medium text-outline text-center">
              {["Pending", "Confirmed", "Processing", "Shipped", "Delivered", "Cancelled", "Failed"].map(l => (
                <span key={l} className="truncate">{l}</span>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-4 lg:border-l lg:border-outline-variant/30 lg:pl-6">
            <h3 className="font-headline-sm text-base font-bold text-on-surface">
              Orders Overview ({activeFilterLabel})
            </h3>
            <div className="flex-1 flex flex-col justify-center gap-5">
              <div
                className="relative w-32 h-32 mx-auto rounded-full"
                style={{
                  background: donutBackground,
                }}
              >
                <div className="absolute inset-2 bg-surface rounded-full flex items-center justify-center flex-col text-center px-1">
                  <span className="font-price-lg text-[20px] text-on-surface tabular-nums">{totalOrders}</span>
                  <span className="font-label-caps text-[10px] text-on-surface-variant">
                    {totalOrders === 0 ? "No orders" : "Total"}
                  </span>
                </div>
              </div>
              <div className="flex flex-col gap-2">
                <div className="flex justify-between items-center font-body-sm text-body-sm">
                  <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full bg-emerald-600 shrink-0" />
                    <span className="text-on-surface">Delivered</span>
                  </div>
                  <span className="font-medium text-on-surface tabular-nums">{donutDeliveredPct}% ({deliveredCount})</span>
                </div>
                <div className="flex justify-between items-center font-body-sm text-body-sm">
                  <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full bg-blue-600 shrink-0" />
                    <span className="text-on-surface">In progress</span>
                  </div>
                  <span className="font-medium text-on-surface tabular-nums">{donutInProgressPct}% ({inProgressCount})</span>
                </div>
                <div className="flex justify-between items-center font-body-sm text-body-sm">
                  <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full bg-amber-500 shrink-0" />
                    <span className="text-on-surface">Pending</span>
                  </div>
                  <span className="font-medium text-on-surface tabular-nums">{donutPendingPct}% ({pendingCount})</span>
                </div>
                <div className="flex justify-between items-center font-body-sm text-body-sm">
                  <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full bg-slate-500 shrink-0" />
                    <span className="text-on-surface">Cancelled</span>
                  </div>
                  <span className="font-medium text-on-surface tabular-nums">{donutCancelledPct}% ({cancelledCount})</span>
                </div>
                <div className="flex justify-between items-center font-body-sm text-body-sm">
                  <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full bg-red-600 shrink-0" />
                    <span className="text-on-surface">Failed Payments</span>
                  </div>
                  <span className="font-medium text-on-surface tabular-nums">{donutFailedPct}% ({failedCount})</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Orders Grid: Today's Orders + Recent Orders */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Today's Orders List */}
        <div aria-label="Today's orders" className="bg-surface border border-outline-variant rounded-xl flex flex-col overflow-hidden">
          <div className="p-5 border-b border-outline-variant flex justify-between items-center bg-surface-container-lowest">
            <div>
              <h3 className="font-headline-sm text-headline-sm text-on-surface">Today&apos;s Orders</h3>
              <p className="text-xs text-on-surface-variant mt-0.5 tabular-nums">
                {todayOrdersList.length} order{todayOrdersList.length === 1 ? "" : "s"} placed today
              </p>
            </div>
            <Link href="/admin/orders" className="min-h-[44px] px-2 py-2 text-xs font-semibold text-primary hover:underline flex items-center gap-1">
              View all <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
            </Link>
          </div>

          {todayOrdersList.length === 0 ? (
            <div className="p-5 text-xs sm:text-sm text-on-surface-variant flex items-center justify-between">
              <span>No orders placed today yet.</span>
              <Link href="/admin/orders" className="text-primary font-semibold hover:underline">
                Browse all orders →
              </Link>
            </div>
          ) : (
            <div className="divide-y divide-outline-variant/20">
              {todayOrdersList.slice(0, 10).map((order) => (
                <Link
                  key={order._id}
                  href={`/admin/orders/${order._id}`}
                  className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-surface-container-lowest transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-semibold text-sm text-primary shrink-0">#{order.orderNumber}</span>
                    <span className="text-sm text-on-surface truncate">{order.userId?.name || "Customer"}</span>
                  </div>
                  <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded text-xs ${getPaymentBadge(order.paymentStatus)}`}>
                      {getPlainPaymentStatus(order.paymentStatus)}
                    </span>
                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded text-xs ${getOrderBadge(order.status)}`}>
                      {getPlainOrderStatus(order.status, order.paymentStatus)}
                    </span>
                    <span className="font-bold text-sm text-on-surface tabular-nums">
                      ₹{order.total?.toLocaleString("en-IN")}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>

        {/* Recent Orders Table */}
        <div className="bg-surface border border-outline-variant rounded-xl flex flex-col overflow-hidden">
          <div className="p-5 border-b border-outline-variant flex justify-between items-center bg-surface-container-lowest">
            <h3 className="font-headline-sm text-headline-sm text-on-surface">Recent Orders</h3>
            <Link href="/admin/orders" className="min-h-[44px] px-2 py-2 font-label-caps text-label-caps text-primary hover:underline flex items-center gap-1">
              View All <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
            </Link>
          </div>
          {/* Mobile Orders Card List (shown on screens < 640px) */}
          <div className="block sm:hidden divide-y divide-outline-variant/20 p-3 space-y-2.5">
            {recentOrders.length === 0 ? (
              <p className="py-6 text-center text-xs text-on-surface-variant font-mono">No recent orders</p>
            ) : (
              recentOrders.map((order) => (
                <Link
                  key={order._id}
                  href={`/admin/orders/${order._id}`}
                  className="block p-3.5 rounded-lg bg-surface-container-low/40 hover:bg-surface-container-low transition-colors space-y-1.5 border border-outline-variant/20"
                >
                  <div className="flex items-center justify-between text-xs font-mono">
                    <span className="font-bold text-primary">#{order.orderNumber}</span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${getOrderBadge(order.status)}`}>
                      {getPlainOrderStatus(order.status, order.paymentStatus)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-on-surface font-medium truncate max-w-[160px]">{order.userId?.name || "Customer"}</span>
                    <div className="flex items-center gap-1.5">
                      <span className={`px-1.5 py-0.2 rounded text-[9px] font-bold ${getPaymentBadge(order.paymentStatus)}`}>
                        {getPlainPaymentStatus(order.paymentStatus)}
                      </span>
                      <span className="font-mono font-bold text-neutral-900 tabular-nums">₹{order.total?.toLocaleString("en-IN")}</span>
                    </div>
                  </div>
                </Link>
              ))
            )}
          </div>

          {/* Desktop Table (hidden on mobile, shown on sm+) */}
          <div className="hidden sm:block overflow-x-auto p-4 sm:p-5">
            <table className="w-full text-left border-collapse min-w-[360px]">
              <thead>
                <tr>
                  <th className="font-label-caps text-label-caps text-on-surface-variant pb-3 border-b border-outline-variant/50 font-medium">Order ID</th>
                  <th className="font-label-caps text-label-caps text-on-surface-variant pb-3 border-b border-outline-variant/50 font-medium">Customer</th>
                  <th className="font-label-caps text-label-caps text-on-surface-variant pb-3 border-b border-outline-variant/50 font-medium text-right">Amount</th>
                  <th className="font-label-caps text-label-caps text-on-surface-variant pb-3 border-b border-outline-variant/50 font-medium text-center">Status</th>
                </tr>
              </thead>
              <tbody className="font-body-sm text-body-sm">
                {recentOrders.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-on-surface-variant font-body-sm">
                      No recent orders
                    </td>
                  </tr>
                ) : recentOrders.map((order) => (
                  <tr key={order._id} className="hover:bg-surface-container-lowest transition-colors border-b border-outline-variant/30 last:border-0 cursor-pointer" onClick={() => router.push(`/admin/orders/${order._id}`)}>
                    <td className="py-3 text-on-surface font-medium font-label-caps text-label-caps">
                      <Link
                        href={`/admin/orders/${order._id}`}
                        onClick={(e) => e.stopPropagation()}
                        className="text-primary hover:underline font-bold inline-flex items-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary rounded-xs"
                      >
                        {order.orderNumber}
                      </Link>
                      <div className="mt-0.5">
                        <span className={`inline-flex items-center px-1.5 py-0.2 rounded font-label-caps text-[9px] ${getPaymentBadge(order.paymentStatus)}`}>
                          {getPlainPaymentStatus(order.paymentStatus)}
                        </span>
                      </div>
                    </td>
                    <td className="py-3 text-on-surface-variant truncate max-w-[120px]">{order.userId?.name || "—"}</td>
                    <td className="py-3 text-on-surface text-right font-medium font-label-caps tabular-nums">₹{order.total?.toLocaleString("en-IN")}</td>
                    <td className="py-3 text-center">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded font-label-caps text-[10px] ${getOrderBadge(order.status)}`}>
                        {getPlainOrderStatus(order.status, order.paymentStatus)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Low Stock Inventory */}
      <section className="bg-surface border border-outline-variant rounded-xl p-5 sm:p-6 flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-outline-variant/30 pb-3">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-error text-[20px]">inventory_2</span>
            <h3 className="font-headline-sm text-base sm:text-lg font-bold text-on-surface">Low Stock Inventory</h3>
            {metrics.lowStockProducts > 0 && (
              <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-error-container/40 text-error border border-error/20">
                {metrics.lowStockProducts} total
              </span>
            )}
          </div>
          <Link
            href="/admin/inventory"
            className="min-h-[44px] px-2 py-2 text-xs font-mono font-bold text-primary hover:underline inline-flex items-center gap-1 self-start sm:self-auto"
          >
            View all →
          </Link>
        </div>

        {/* List of at most 5 low stock products */}
        {(!metrics.lowStockList || metrics.lowStockList.length === 0) ? (
          <div className="py-2 text-xs text-emerald-800 font-medium flex items-center gap-2">
            <span className="material-symbols-outlined text-[18px] shrink-0">check_circle</span>
            <span>All products are well stocked</span>
          </div>
        ) : (
          <div className="divide-y divide-outline-variant/20">
            {limitLowStockItems(metrics.lowStockList).map((item) => (
              <div key={item.id + (item.variant || "")} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex flex-col min-w-0">
                  <span className="text-xs sm:text-sm font-semibold text-on-surface truncate">{item.name}</span>
                  <div className="flex items-center gap-2 text-[11px] font-mono text-on-surface-variant">
                    {item.variant && <span>Variant: {item.variant}</span>}
                    {item.sku && <span>SKU: {item.sku}</span>}
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                  <span className="px-2 py-0.5 rounded text-xs font-mono font-bold bg-error-container/40 text-error border border-error/30">
                    {item.stock} unit{item.stock === 1 ? "" : "s"} left
                  </span>
                  <Link
                    href={`/admin/products/${encodeURIComponent(item.id)}/inventory`}
                    className="min-h-[44px] px-3 py-2 bg-surface border border-outline-variant hover:border-primary text-primary font-mono text-xs font-bold uppercase rounded-lg transition-colors inline-flex items-center gap-1"
                  >
                    <span>Restock</span>
                    <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Live Order Alert Floating Toast */}
      {liveOrderToast && (
        <div
          role="alert"
          aria-live="polite"
          className="fixed bottom-6 right-6 z-50 bg-neutral-900 text-white px-5 py-4 rounded-2xl shadow-2xl flex items-center gap-4 animate-in slide-in-from-bottom-5 duration-300 border border-neutral-700"
        >
          <div className="w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
            <Package className="w-5 h-5" />
          </div>
          <div className="space-y-0.5">
            <p className="font-bold text-sm">New Order Received!</p>
            <p className="text-xs text-neutral-300">
              #{liveOrderToast.orderNumber} — ₹{liveOrderToast.total?.toLocaleString("en-IN")}
            </p>
          </div>
          <Link
            href="/admin/orders"
            onClick={() => setLiveOrderToast(null)}
            className="ml-2 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-lg transition-colors cursor-pointer"
          >
            View
          </Link>
          <button
            type="button"
            onClick={() => setLiveOrderToast(null)}
            className="p-1 text-neutral-400 hover:text-white transition-colors cursor-pointer"
            aria-label="Dismiss alert"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="h-8" />
    </div>
  );
}
