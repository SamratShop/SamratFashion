"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useAuthStore } from "@/store/useAuthStore";
import { api } from "@/lib/api";
import { toast } from "sonner";
import {
  subscribeToPush,
  unsubscribeFromPush,
  isSubscribedToPush,
  isPushSupported,
} from "@/lib/pushNotifications";
import {
  ADMIN_UNREAD_EVENT,
  markAdminSectionSeen,
  type AdminUnreadCounts,
} from "@/lib/adminUnread";

interface UnreadOrderAlert {
  _id: string;
  orderNumber: string;
  total: number;
  customerName: string;
  createdAt: string;
}

interface UnreadReturnAlert {
  _id: string;
  orderId: string;
  orderNumber?: string | null;
  requestType: "RETURN" | "EXCHANGE";
  status: string;
  customerName: string;
  createdAt: string;
}

interface UnreadCancelAlert {
  _id: string;
  orderNumber: string;
  customerName: string;
  cancelledAt: string;
}

interface UnreadAlertItems {
  orders: UnreadOrderAlert[];
  returns: UnreadReturnAlert[];
  cancellations: UnreadCancelAlert[];
}

interface BellPanelSnapshot {
  counts: AdminUnreadCounts;
  items: UnreadAlertItems;
}

interface AdminHeaderProps {
  onMenuToggle: () => void;
}

const EMPTY_COUNTS: AdminUnreadCounts = {
  unreadOrders: 0,
  unreadReturns: 0,
  unreadCancellations: 0,
};

const EMPTY_ITEMS: UnreadAlertItems = {
  orders: [],
  returns: [],
  cancellations: [],
};

export function AdminHeader({ onMenuToggle }: AdminHeaderProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout } = useAuthStore();
  const [quickSearch, setQuickSearch] = useState("");
  const [unreadCounts, setUnreadCounts] = useState<AdminUnreadCounts>(EMPTY_COUNTS);
  const [unreadItems, setUnreadItems] = useState<UnreadAlertItems>(EMPTY_ITEMS);
  const [bellOpen, setBellOpen] = useState(false);
  const [panelSnapshot, setPanelSnapshot] = useState<BellPanelSnapshot | null>(null);
  const bellRef = useRef<HTMLDivElement>(null);
  const [isPushSubscribed, setIsPushSubscribed] = useState(false);
  const [pushLoading, setPushLoading] = useState(false);
  const [pushSupported, setPushSupported] = useState(false);

  useEffect(() => {
    setPushSupported(isPushSupported());
    isSubscribedToPush().then((sub) => setIsPushSubscribed(sub)).catch(() => {});
  }, []);

  const handleTogglePush = async () => {
    setPushLoading(true);
    try {
      if (isPushSubscribed) {
        await unsubscribeFromPush();
        setIsPushSubscribed(false);
        toast.success("Desktop push alerts disabled on this device.");
      } else {
        const res = await subscribeToPush();
        if (res.success) {
          setIsPushSubscribed(true);
          toast.success("Desktop push alerts enabled on this device.");
        } else {
          toast.error(res.error || "Failed to enable browser notifications");
        }
      }
    } catch (err: any) {
      toast.error(err.message || "Notification error");
    } finally {
      setPushLoading(false);
    }
  };

  const refreshUnread = useCallback(async () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    try {
      const res = await api.get("/admin/orders/poll");
      const data = res.data?.data;
      if (!data) return;
      setUnreadCounts({
        unreadOrders: typeof data.unreadOrders === "number" ? data.unreadOrders : 0,
        unreadReturns: typeof data.unreadReturns === "number" ? data.unreadReturns : 0,
        unreadCancellations:
          typeof data.unreadCancellations === "number" ? data.unreadCancellations : 0,
      });
      if (data.unreadItems) {
        setUnreadItems({
          orders: Array.isArray(data.unreadItems.orders) ? data.unreadItems.orders : [],
          returns: Array.isArray(data.unreadItems.returns) ? data.unreadItems.returns : [],
          cancellations: Array.isArray(data.unreadItems.cancellations)
            ? data.unreadItems.cancellations
            : [],
        });
      }
    } catch {
      // Fail silently so header rendering never breaks
    }
  }, []);

  useEffect(() => {
    refreshUnread();
  }, [refreshUnread, pathname]);

  useEffect(() => {
    const handleUnreadUpdate = (event: Event) => {
      const detail = (event as CustomEvent<AdminUnreadCounts>).detail;
      if (detail) {
        setUnreadCounts(detail);
      }
    };
    window.addEventListener(ADMIN_UNREAD_EVENT, handleUnreadUpdate);
    const timer = setInterval(refreshUnread, 60000);
    return () => {
      window.removeEventListener(ADMIN_UNREAD_EVENT, handleUnreadUpdate);
      clearInterval(timer);
    };
  }, [refreshUnread]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) {
        setBellOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBellOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const totalUnread =
    unreadCounts.unreadOrders + unreadCounts.unreadReturns + unreadCounts.unreadCancellations;

  const handleToggleBell = () => {
    if (bellOpen) {
      setBellOpen(false);
      return;
    }
    setPanelSnapshot({
      counts: { ...unreadCounts },
      items: {
        orders: [...unreadItems.orders],
        returns: [...unreadItems.returns],
        cancellations: [...unreadItems.cancellations],
      },
    });
    setBellOpen(true);

    if (totalUnread > 0) {
      markAdminSectionSeen("all");
    }
  };

  const handleLogout = async () => {
    try {
      await logout();
      router.push("/admin/login");
    } catch {
      // Logout failed after retry; keep local state intact and let user retry
    }
  };

  // Create a readable breadcrumb from pathname
  const getPageTitle = () => {
    if (pathname === "/admin") return "Dashboard";
    const parts = pathname.split("/").filter(Boolean);
    if (parts.length > 1) {
      return parts[1]
        .split("-")
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" ");
    }
    return "Admin";
  };

  const getSearchContext = () => {
    if (pathname.startsWith("/admin/products") || pathname.startsWith("/admin/inventory")) {
      return { placeholder: "Jump to product or SKU...", target: "/admin/products" };
    }
    if (pathname.startsWith("/admin/customers")) {
      return { placeholder: "Jump to customer...", target: "/admin/customers" };
    }
    if (pathname.startsWith("/admin/coupons")) {
      return { placeholder: "Jump to coupon code...", target: "/admin/coupons" };
    }
    return { placeholder: "Jump to order #...", target: "/admin/orders" };
  };

  const searchCtx = getSearchContext();

  const handleQuickSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = quickSearch.trim();
    if (!q) return;
    router.push(`${searchCtx.target}?search=${encodeURIComponent(q)}`);
    setQuickSearch("");
  };

  return (
    <header className="fixed top-0 right-0 left-0 lg:left-64 z-40 flex justify-between items-center px-3 sm:px-6 h-16 bg-surface border-b border-outline-variant transition-all">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        {/* Mobile Menu Toggle */}
        <button
          onClick={onMenuToggle}
          className="lg:hidden p-2 text-on-surface-variant hover:bg-surface-container-low rounded-lg transition-colors touch-target-base flex items-center justify-center shrink-0"
          aria-label="Open navigation menu"
        >
          <span className="material-symbols-outlined text-[22px]">menu</span>
        </button>

        <h2 className="font-headline-sm text-sm font-bold text-on-surface tracking-tight hidden sm:block shrink-0">
          VIRASAT CLUB OPS
        </h2>
        <div className="h-4 w-px bg-outline-variant/60 mx-1 hidden sm:block shrink-0" />
        <span className="font-mono text-xs text-on-surface-variant truncate font-bold uppercase">{getPageTitle()}</span>
      </div>

      <div className="flex items-center gap-2 sm:gap-4 min-w-0 shrink-0">
        <form onSubmit={handleQuickSearch} className="relative min-w-0">
          <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant text-[18px]">
            search
          </span>
          <input
            type="text"
            value={quickSearch}
            onChange={(e) => setQuickSearch(e.target.value)}
            placeholder={searchCtx.placeholder}
            aria-label={searchCtx.placeholder}
            className="w-28 sm:w-52 md:w-64 bg-surface-container-low border border-outline-variant text-on-surface rounded-full py-2 pl-8 sm:pl-10 pr-2.5 sm:pr-4 font-body-sm text-body-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-[border-color,box-shadow] duration-150 ease-out placeholder:text-on-surface-variant/70"
          />
        </form>

        {/* Live Alerts Bell */}
        <div className="relative flex items-center gap-2" ref={bellRef}>
          <button
            type="button"
            onClick={handleToggleBell}
            title={totalUnread > 0 ? `${totalUnread} unread alert(s)` : "Live Alerts"}
            aria-label={totalUnread > 0 ? `Live Alerts (${totalUnread} unread)` : "Live Alerts"}
            aria-expanded={bellOpen}
            aria-haspopup="true"
            className="p-2 text-on-surface-variant hover:bg-surface-container-low rounded-full transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] relative flex items-center justify-center cursor-pointer"
          >
            <span className="material-symbols-outlined">notifications</span>
            {totalUnread > 0 && (
              <span
                className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-mono font-bold tabular-nums flex items-center justify-center shadow-xs"
                aria-label={`${totalUnread} unread alerts`}
              >
                {totalUnread > 99 ? "99+" : totalUnread}
              </span>
            )}
          </button>

          {bellOpen && (() => {
            const snap = panelSnapshot || { counts: unreadCounts, items: unreadItems };
            const snapTotal =
              snap.counts.unreadOrders +
              snap.counts.unreadReturns +
              snap.counts.unreadCancellations;

            return (
              <div
                style={{ transformOrigin: "top right" }}
                className="absolute right-0 top-full mt-2 w-80 sm:w-96 bg-surface-container-lowest border border-outline-variant/40 rounded-xl shadow-[0_16px_48px_rgba(15,23,42,0.16)] z-50 overflow-hidden transition-[opacity,transform] duration-150 ease-out"
                role="dialog"
                aria-label="Live admin alerts"
              >
                <div className="px-4 py-3 border-b border-outline-variant/20 bg-surface-bright flex items-center justify-between">
                  <span className="font-mono text-xs uppercase font-bold tracking-wider text-on-surface">
                    Live Alerts
                  </span>
                  {snapTotal > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary font-mono text-[10px] font-bold tabular-nums">
                      {snapTotal} unread
                    </span>
                  )}
                </div>

                {snapTotal === 0 ? (
                  <div className="px-4 py-8 text-center space-y-1.5">
                    <span className="material-symbols-outlined text-[28px] text-emerald-600">
                      check_circle
                    </span>
                    <p className="font-body-sm text-sm font-semibold text-on-surface">
                      You&apos;re all caught up
                    </p>
                    <p className="font-mono text-[11px] text-on-surface-variant">
                      No new orders, returns, or cancellations.
                    </p>
                  </div>
                ) : (
                  <div className="max-h-[380px] overflow-y-auto divide-y divide-outline-variant/20">
                    {snap.counts.unreadOrders > 0 && (
                      <div className="p-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[10px] uppercase font-bold tracking-wider text-emerald-700">
                            New Orders ({snap.counts.unreadOrders})
                          </span>
                          <Link
                            href="/admin/orders"
                            onClick={() => setBellOpen(false)}
                            className="font-mono text-[11px] font-bold text-primary hover:underline"
                          >
                            View all
                          </Link>
                        </div>
                        {snap.items.orders.length > 0 ? (
                          <ul className="space-y-1">
                            {snap.items.orders.map((ord) => (
                              <li key={ord._id}>
                                <Link
                                  href={`/admin/orders/${ord._id}`}
                                  onClick={() => setBellOpen(false)}
                                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-surface-container-low transition-colors text-xs"
                                >
                                  <div className="min-w-0">
                                    <p className="font-mono font-bold text-primary truncate">
                                      #{ord.orderNumber}
                                    </p>
                                    <p className="text-[11px] text-on-surface-variant truncate">
                                      {ord.customerName}
                                    </p>
                                  </div>
                                  <span className="font-mono font-bold text-on-surface tabular-nums shrink-0">
                                    ₹{ord.total.toLocaleString("en-IN")}
                                  </span>
                                </Link>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <Link
                            href="/admin/orders"
                            onClick={() => setBellOpen(false)}
                            className="block px-2.5 py-1.5 rounded-lg hover:bg-surface-container-low text-xs text-primary font-mono font-bold"
                          >
                            Open {snap.counts.unreadOrders} new order(s) →
                          </Link>
                        )}
                      </div>
                    )}

                    {snap.counts.unreadReturns > 0 && (
                      <div className="p-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[10px] uppercase font-bold tracking-wider text-amber-700">
                            Returns ({snap.counts.unreadReturns})
                          </span>
                          <Link
                            href="/admin/returns"
                            onClick={() => setBellOpen(false)}
                            className="font-mono text-[11px] font-bold text-primary hover:underline"
                          >
                            View all
                          </Link>
                        </div>
                        {snap.items.returns.length > 0 ? (
                          <ul className="space-y-1">
                            {snap.items.returns.map((ret) => (
                              <li key={ret._id}>
                                <Link
                                  href={`/admin/returns/${ret._id}`}
                                  onClick={() => setBellOpen(false)}
                                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-surface-container-low transition-colors text-xs"
                                >
                                  <div className="min-w-0">
                                    <p className="font-mono font-bold text-amber-800 truncate">
                                      {ret.requestType === "EXCHANGE" ? "Exchange" : "Return"}{" "}
                                      {ret.orderNumber ? `#${ret.orderNumber}` : ""}
                                    </p>
                                    <p className="text-[11px] text-on-surface-variant truncate">
                                      {ret.customerName}
                                    </p>
                                  </div>
                                  <span className="font-mono text-[10px] uppercase text-on-surface-variant shrink-0">
                                    {ret.status}
                                  </span>
                                </Link>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <Link
                            href="/admin/returns"
                            onClick={() => setBellOpen(false)}
                            className="block px-2.5 py-1.5 rounded-lg hover:bg-surface-container-low text-xs text-primary font-mono font-bold"
                          >
                            Open {snap.counts.unreadReturns} return request(s) →
                          </Link>
                        )}
                      </div>
                    )}

                    {snap.counts.unreadCancellations > 0 && (
                      <div className="p-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[10px] uppercase font-bold tracking-wider text-rose-700">
                            Cancellations ({snap.counts.unreadCancellations})
                          </span>
                          <Link
                            href="/admin/orders?status=CANCELLED"
                            onClick={() => setBellOpen(false)}
                            className="font-mono text-[11px] font-bold text-primary hover:underline"
                          >
                            View all
                          </Link>
                        </div>
                        {snap.items.cancellations.length > 0 ? (
                          <ul className="space-y-1">
                            {snap.items.cancellations.map((c) => (
                              <li key={c._id}>
                                <Link
                                  href={`/admin/orders/${c._id}`}
                                  onClick={() => setBellOpen(false)}
                                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-surface-container-low transition-colors text-xs"
                                >
                                  <div className="min-w-0">
                                    <p className="font-mono font-bold text-rose-700 truncate">
                                      #{c.orderNumber}
                                    </p>
                                    <p className="text-[11px] text-on-surface-variant truncate">
                                      {c.customerName}
                                    </p>
                                  </div>
                                  <span className="font-mono text-[10px] uppercase text-rose-700 shrink-0">
                                    Cancelled
                                  </span>
                                </Link>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <Link
                            href="/admin/orders?status=CANCELLED"
                            onClick={() => setBellOpen(false)}
                            className="block px-2.5 py-1.5 rounded-lg hover:bg-surface-container-low text-xs text-primary font-mono font-bold"
                          >
                            Open {snap.counts.unreadCancellations} cancellation(s) →
                          </Link>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="px-4 py-2.5 border-t border-outline-variant/20 bg-surface-container-low/60 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-on-surface flex items-center gap-1.5">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          isPushSubscribed ? "bg-emerald-500" : "bg-neutral-400"
                        }`}
                      />
                      Desktop Push
                    </p>
                    <p className="text-[10px] text-on-surface-variant truncate">
                      {isPushSubscribed ? "Active on this browser" : "Off on this browser"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleTogglePush}
                    disabled={pushLoading || !pushSupported}
                    className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-colors shrink-0 disabled:opacity-50 ${
                      isPushSubscribed
                        ? "bg-blue-600 text-white hover:bg-blue-700"
                        : "bg-surface border border-outline-variant text-on-surface hover:border-primary"
                    }`}
                  >
                    {pushLoading ? "..." : isPushSubscribed ? "Disable" : "Enable"}
                  </button>
                </div>
              </div>
            );
          })()}
        </div>

        {/* Profile */}
        <div className="flex items-center gap-2 sm:gap-3 pl-2 sm:pl-3 border-l border-outline-variant/40">
          <div className="flex flex-col items-end hidden sm:flex">
            <span className="font-body-sm text-xs font-bold text-on-surface truncate max-w-[120px]">
              {user?.name || "Admin"}
            </span>
            <span className="font-mono text-[9px] text-on-surface-variant uppercase">
              {user?.role === "SUPER_ADMIN" ? "Super Admin" : "Admin"}
            </span>
          </div>
          <button
            onClick={handleLogout}
            className="p-2 text-on-surface-variant hover:text-red-600 transition-colors rounded-lg hover:bg-surface-container-low"
            title="Logout"
            aria-label="Logout"
          >
            <span className="material-symbols-outlined text-[20px]">logout</span>
          </button>
        </div>
      </div>
    </header>
  );
}
