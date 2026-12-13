"use client";

import { useEffect, useState, useMemo, useCallback } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { ADMIN_UNREAD_EVENT, type AdminUnreadCounts } from "@/lib/adminUnread";
import { useAuthStore } from "@/store/useAuthStore";
import {
  AdminModule,
  AdminPermissionsData,
  fetchAdminPermissions,
} from "@/lib/adminPermissions";

export interface NavItem {
  name: string;
  href: string;
  icon: string;
  module?: AdminModule;
  feature?: "customDesign" | "bulkOrders";
  superAdminOnly?: boolean;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

export const navGroups: NavGroup[] = [
  {
    title: "Overview",
    items: [
      { name: "Dashboard", href: "/admin", icon: "dashboard", module: "dashboard" }
    ]
  },
  {
    title: "Store Management",
    items: [
      { name: "Orders", href: "/admin/orders", icon: "shopping_bag", module: "orders" },
      { name: "Products", href: "/admin/products", icon: "inventory_2", module: "products" },
      { name: "Categories", href: "/admin/categories", icon: "category", module: "categories" },
      { name: "Inventory", href: "/admin/inventory", icon: "warehouse", module: "inventory" },
      { name: "Bulk Orders", href: "/admin/bulk-orders", icon: "view_in_ar", module: "bulkOrders", feature: "bulkOrders" },
      { name: "Customers", href: "/admin/customers", icon: "group", module: "customers" },
      { name: "Returns", href: "/admin/returns", icon: "assignment_return", module: "returns" },
      { name: "Reviews", href: "/admin/reviews", icon: "star", module: "reviews" },
      { name: "Support", href: "/admin/support", icon: "support_agent", module: "support" },
      { name: "Store Settings", href: "/admin/settings", icon: "settings", module: "settings" }
    ]
  },
  {
    title: "Marketing & CMS",
    items: [
      { name: "Banners", href: "/admin/banners", icon: "view_carousel", module: "banners" },
      { name: "Campaigns & Offers", href: "/admin/campaigns", icon: "campaign", module: "campaigns" },
      { name: "Coupons", href: "/admin/coupons", icon: "sell", module: "coupons" },
      { name: "Influencers", href: "/admin/influencers", icon: "diversity_3", module: "influencers" },
      { name: "Themes", href: "/admin/themes", icon: "auto_awesome", module: "themes" }
    ]
  },
  {
    title: "Operations & Reporting",
    items: [
      { name: "GST & Accounts", href: "/admin/gst-accounting", icon: "account_balance", module: "gstAccounting" },
      { name: "Invoice Register", href: "/admin/invoices", icon: "receipt_long", module: "invoices" },
      { name: "Inventory Ledger", href: "/admin/inventory-ledger", icon: "history", module: "inventoryLedger" },
      { name: "Notification Logs", href: "/admin/notifications", icon: "mail", module: "notifications" },
      { name: "Payment Reconciliation", href: "/admin/payment-reconciliation", icon: "fact_check", module: "paymentReconciliation" },
      { name: "Payment Diagnostics", href: "/admin/payment-attempts", icon: "credit_card", module: "paymentDiagnostics" },
      { name: "Audit Logs", href: "/admin/audit-logs", icon: "shield", module: "auditLogs" },
      { name: "Webhook Monitor", href: "/admin/webhooks", icon: "sensors", module: "webhooks" },
      { name: "System Health", href: "/admin/system-health", icon: "monitor_heart", module: "systemHealth" },
      { name: "Team Management", href: "/admin/team", icon: "shield_person", superAdminOnly: true }
    ]
  }
];

interface AdminSidebarProps {
  open?: boolean;
  onClose?: () => void;
}

export function AdminSidebar({ open, onClose }: AdminSidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { logout, user } = useAuthStore();
  const [permissionsData, setPermissionsData] = useState<AdminPermissionsData | null>(null);
  const [unreadCounts, setUnreadCounts] = useState<AdminUnreadCounts>({
    unreadOrders: 0,
    unreadReturns: 0,
    unreadCancellations: 0,
  });

  const opsStorageKey = user?.id
    ? `admin_sidebar_ops_expanded_${user.id}`
    : "admin_sidebar_ops_expanded";
  const [opsExpanded, setOpsExpanded] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(opsStorageKey);
      setOpsExpanded(saved === "true");
    } catch {
      // Ignore localStorage unavailability
    }
  }, [opsStorageKey]);

  const toggleOpsExpanded = () => {
    setOpsExpanded((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(opsStorageKey, String(next));
      } catch {
        // Ignore localStorage unavailability
      }
      return next;
    });
  };

  const canViewOrders = useMemo(() => {
    if (!permissionsData) return false;
    if (permissionsData.isSuperAdmin) return true;
    const level = permissionsData.permissions?.orders;
    return level === "view" || level === "manage";
  }, [permissionsData]);

  const canViewReturns = useMemo(() => {
    if (!permissionsData) return false;
    if (permissionsData.isSuperAdmin) return true;
    const level = permissionsData.permissions?.returns;
    return level === "view" || level === "manage";
  }, [permissionsData]);

  const refreshUnreadCounts = useCallback(async () => {
    if (!canViewOrders && !canViewReturns) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    try {
      const res = await api.get("/admin/orders/poll");
      const data = res.data?.data;
      if (data) {
        setUnreadCounts({
          unreadOrders: typeof data.unreadOrders === "number" ? data.unreadOrders : 0,
          unreadReturns: typeof data.unreadReturns === "number" ? data.unreadReturns : 0,
          unreadCancellations:
            typeof data.unreadCancellations === "number" ? data.unreadCancellations : 0,
        });
      }
    } catch {
      // Fail silently — sidebar badge must never interrupt navigation
    }
  }, [canViewOrders, canViewReturns]);

  useEffect(() => {
    refreshUnreadCounts();
  }, [refreshUnreadCounts, pathname]);

  useEffect(() => {
    const handleUnreadUpdate = (event: Event) => {
      const detail = (event as CustomEvent<AdminUnreadCounts>).detail;
      if (detail) {
        setUnreadCounts(detail);
      }
    };
    window.addEventListener(ADMIN_UNREAD_EVENT, handleUnreadUpdate);
    const timer = setInterval(refreshUnreadCounts, 60000);
    return () => {
      window.removeEventListener(ADMIN_UNREAD_EVENT, handleUnreadUpdate);
      clearInterval(timer);
    };
  }, [refreshUnreadCounts]);

  useEffect(() => {
    let active = true;
    fetchAdminPermissions()
      .then((data) => {
        if (active) setPermissionsData(data);
      })
      .catch(() => {
        // Fallback for network issues
      });
    return () => {
      active = false;
    };
  }, []);

  const visibleNavGroups = useMemo(() => {
    if (!permissionsData) return [];

    return navGroups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => {
          // 1. Super Admin only check
          if (item.superAdminOnly) {
            const isSuper = permissionsData.isSuperAdmin || user?.role === "SUPER_ADMIN";
            return Boolean(isSuper);
          }

          // 2. Feature flag check
          if (item.feature) {
            if (!permissionsData.features[item.feature]) return false;
          }

          // 3. Permission level check
          if (item.module) {
            if (permissionsData.isSuperAdmin) return true;
            const level = permissionsData.permissions[item.module];
            return level === "view" || level === "manage";
          }

          return true;
        }),
      }))
      .filter((group) => group.items.length > 0);
  }, [permissionsData, user]);

  const canManageProducts = useMemo(() => {
    if (!permissionsData) return false;
    if (permissionsData.isSuperAdmin) return true;
    return permissionsData.permissions.products === "manage";
  }, [permissionsData]);

  const handleSignOut = async () => {
    onClose?.();
    await logout();
    router.replace("/admin/login");
  };

  return (
    <>
      {/* Mobile overlay backdrop */}
      {open && (
        <div
          className="fixed inset-0 bg-on-background/30 z-40 lg:hidden backdrop-blur-sm"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`
          fixed left-0 top-0 bottom-0 z-50 flex flex-col pt-4 pb-6
          bg-surface-container-lowest border-r border-outline-variant
          w-64 h-full transition-transform duration-300
          ${open ? "translate-x-0" : "-translate-x-full"} lg:translate-x-0
        `}
      >
        {/* Header */}
        <div className="px-6 pb-4 border-b border-outline-variant/40 mb-3 flex flex-col gap-1">
          <div className="flex items-center justify-between">
            <h1 className="font-headline-sm text-base font-bold text-on-surface tracking-tight uppercase">
              Operations Hub
            </h1>
            {/* Mobile close button */}
            <button
              onClick={onClose}
              aria-label="Close admin menu"
              className="lg:hidden p-1 -mr-1 text-on-surface-variant hover:text-on-surface rounded transition-colors"
            >
              <span className="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>
          <div className="flex items-center justify-between">
            <span className="font-mono text-[9.5px] uppercase tracking-wider text-brand font-bold">
              VIRASAT CLUB
            </span>
            {permissionsData?.roleName && (
              <span className="font-mono text-[9.5px] bg-brand-subtle text-brand border border-brand-border px-1.5 py-0.5 rounded uppercase font-bold truncate max-w-[110px]">
                {permissionsData.roleName}
              </span>
            )}
          </div>
        </div>

        {/* Grouped Navigation */}
        <nav className="flex-1 overflow-y-auto px-2 space-y-5 custom-scrollbar">
          {visibleNavGroups.map((group) => {
            const isOpsGroup = group.title === "Operations & Reporting";
            const showItems = !isOpsGroup || opsExpanded;
            return (
            <div key={group.title} className="space-y-1">
              {isOpsGroup ? (
                <button
                  type="button"
                  onClick={toggleOpsExpanded}
                  aria-expanded={opsExpanded}
                  className="w-full px-4 py-1 flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.18em] text-neutral-600 hover:text-neutral-950 font-bold transition-colors cursor-pointer"
                >
                  <span>{group.title}</span>
                  <span
                    className={`material-symbols-outlined text-[16px] transition-transform duration-150 ease-out ${
                      opsExpanded ? "rotate-180" : ""
                    }`}
                  >
                    expand_more
                  </span>
                </button>
              ) : (
                <p className="px-4 text-[10.5px] font-mono uppercase tracking-[0.18em] text-neutral-600 font-bold">
                  {group.title}
                </p>
              )}
              {showItems && (
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const active = pathname === item.href || (item.href !== "/admin" && pathname.startsWith(item.href));
                  const showOrdersUnread = item.module === "orders" && unreadCounts.unreadOrders > 0;
                  const showCancelUnread = item.module === "orders" && unreadCounts.unreadCancellations > 0;
                  const showReturnUnread = item.module === "returns" && unreadCounts.unreadReturns > 0;
                  return (
                    <Link
                      key={item.name}
                      href={item.href}
                      onClick={onClose}
                      className={`
                        flex items-center gap-2.5 rounded-lg px-3 py-2 mx-1
                        transition-colors duration-150 group text-xs min-h-[38px] active:scale-[0.98]
                        ${active
                          ? "bg-brand text-white font-bold shadow-xs"
                          : "text-on-surface-variant hover:bg-brand-subtle hover:text-brand font-medium"
                        }
                      `}
                    >
                      <span
                        className={`material-symbols-outlined text-[18px] transition-colors shrink-0 ${active ? "text-white" : "text-on-surface-variant group-hover:text-brand"}`}
                        style={{ fontVariationSettings: active ? "'FILL' 1" : "'FILL' 0" }}
                      >
                        {item.icon}
                      </span>
                      <span className="font-body-sm font-medium tracking-tight truncate">{item.name}</span>
                      {(showOrdersUnread || showCancelUnread) && (
                        <span className="ml-auto flex items-center gap-1 shrink-0">
                          {showCancelUnread && (
                            <span
                              className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${
                                active
                                  ? "bg-rose-500 text-white"
                                  : "bg-rose-100 text-rose-800 border border-rose-300"
                              }`}
                              title={`${unreadCounts.unreadCancellations} unread cancelled order(s)`}
                              aria-label={`${unreadCounts.unreadCancellations} unread cancellations`}
                            >
                              {unreadCounts.unreadCancellations} cancel
                            </span>
                          )}
                          {showOrdersUnread && (
                            <span
                              className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${
                                active
                                  ? "bg-emerald-400 text-neutral-950"
                                  : "bg-emerald-100 text-emerald-900 border border-emerald-300"
                              }`}
                              title={`${unreadCounts.unreadOrders} unread order(s)`}
                              aria-label={`${unreadCounts.unreadOrders} unread orders`}
                            >
                              {unreadCounts.unreadOrders}
                            </span>
                          )}
                        </span>
                      )}
                      {showReturnUnread && (
                        <span
                          className={`ml-auto px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums shrink-0 ${
                            active
                              ? "bg-amber-400 text-neutral-950"
                              : "bg-amber-100 text-amber-900 border border-amber-300"
                          }`}
                          title={`${unreadCounts.unreadReturns} unread return / exchange request(s)`}
                          aria-label={`${unreadCounts.unreadReturns} unread returns`}
                        >
                          {unreadCounts.unreadReturns}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
              )}
            </div>
            );
          })}
        </nav>

        {/* Action Button & Sign Out */}
        <div className="px-4 mt-3 pt-3 border-t border-outline-variant/30 space-y-2">
          {canManageProducts && (
            <Link
              href="/admin/products/new"
              onClick={onClose}
              className="w-full bg-brand text-white font-mono text-[11px] font-bold uppercase tracking-wider py-3 rounded-lg hover:bg-brand-hover transition-colors duration-150 ease-out active:scale-[0.98] flex items-center justify-center gap-1.5 shadow-xs min-h-[44px]"
            >
              <span className="material-symbols-outlined text-[16px]">add</span>
              <span>New Product</span>
            </Link>
          )}
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full flex items-center justify-center gap-2 text-neutral-600 hover:text-red-700 text-xs font-mono uppercase font-bold py-1.5 transition-colors cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px]">logout</span>
            <span>Sign Out</span>
          </button>
        </div>
      </aside>
    </>
  );
}
