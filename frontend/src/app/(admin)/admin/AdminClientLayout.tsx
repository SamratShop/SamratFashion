"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ProtectedRoute } from "@/components/providers/ProtectedRoute";
import { AdminSidebar } from "./AdminSidebar";
import { AdminHeader } from "./AdminHeader";
import {
  AdminPermissionsData,
  fetchAdminPermissions,
  isRouteAllowed,
  getFirstAllowedRoute,
} from "@/lib/adminPermissions";
import { Loader2, ShieldAlert } from "lucide-react";

export default function AdminClientLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [permissions, setPermissions] = useState<AdminPermissionsData | null>(null);
  const [loadingPermissions, setLoadingPermissions] = useState(true);
  const [isNavigating, setIsNavigating] = useState(false);
  const isMountedRef = useRef(true);
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Reset navigation indicator on route change
  useEffect(() => {
    setIsNavigating(false);
  }, [pathname]);

  // Instant feedback on link click: shows top progress loader immediately
  useEffect(() => {
    const handleDocumentClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement)?.closest("a");
      if (!target) return;
      const href = target.getAttribute("href");
      if (
        href &&
        href.startsWith("/admin") &&
        href !== pathname &&
        !target.target &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey
      ) {
        setIsNavigating(true);
      }
    };

    window.addEventListener("click", handleDocumentClick);
    return () => window.removeEventListener("click", handleDocumentClick);
  }, [pathname]);

  const loadPermissions = useCallback(async () => {
    setLoadingPermissions(true);
    try {
      const data = await fetchAdminPermissions(true);
      if (isMountedRef.current) {
        setPermissions(data);
        setLoadingPermissions(false);
      }
    } catch {
      if (isMountedRef.current) {
        setPermissions(null);
        setLoadingPermissions(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadPermissions();
  }, [loadPermissions]);

  const allowed = permissions ? isRouteAllowed(pathname, permissions) : false;

  useEffect(() => {
    if (loadingPermissions || !permissions) return;

    if (!allowed) {
      const firstRoute = getFirstAllowedRoute(permissions);
      if (pathname === "/admin") {
        // Staff user has no dashboard permission: land on the first module they DO have
        if (firstRoute && firstRoute !== "/admin") {
          router.replace(firstRoute);
        }
      } else {
        // Redirect directly to first allowed module (or /admin if none allowed)
        const target = firstRoute ?? "/admin";
        if (target !== pathname) {
          router.replace(target);
        }
      }
    }
  }, [loadingPermissions, permissions, allowed, pathname, router]);

  // While checking permissions on initial load
  if (loadingPermissions) {
    return (
      <ProtectedRoute allowedRoles={["ADMIN", "SUPER_ADMIN"]}>
        <div className="admin-theme min-h-screen flex flex-col items-center justify-center bg-background gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
          <span className="font-mono text-xs uppercase tracking-wider text-neutral-500">
            Checking Permissions...
          </span>
        </div>
      </ProtectedRoute>
    );
  }

  // Fail closed when permissions could not be fetched
  if (!permissions) {
    return (
      <ProtectedRoute allowedRoles={["ADMIN", "SUPER_ADMIN"]}>
        <div className="admin-theme min-h-screen flex items-center justify-center bg-background p-6">
          <div className="max-w-md w-full bg-white border border-neutral-200 rounded-xl p-8 text-center shadow-xs">
            <div className="w-12 h-12 rounded-full bg-neutral-100 flex items-center justify-center mx-auto mb-4 text-neutral-600">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <h2 className="text-lg font-bold text-neutral-900 mb-2">Unable to Verify Permissions</h2>
            <p className="text-sm text-neutral-600 mb-6">
              We could not load your admin access permissions. Please try again.
            </p>
            <button
              type="button"
              onClick={() => void loadPermissions()}
              className="inline-flex items-center justify-center px-4 py-2 rounded-lg bg-primary text-on-primary text-sm font-semibold transition-[opacity,transform] duration-150 ease-out hover:opacity-90 active:scale-[0.97]"
            >
              Try again
            </button>
          </div>
        </div>
      </ProtectedRoute>
    );
  }

  // If user opened a forbidden URL (while redirect is in flight)
  if (!allowed) {
    // If user has no dashboard permission AND no other allowed module exists
    if (pathname === "/admin" && !getFirstAllowedRoute(permissions)) {
      return (
        <ProtectedRoute allowedRoles={["ADMIN", "SUPER_ADMIN"]}>
          <div className="admin-theme bg-background text-on-background font-body-md text-body-md min-h-screen flex w-full">
            <AdminSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
            <div className="flex-1 flex flex-col lg:ml-64 relative min-w-0 w-full">
              <AdminHeader onMenuToggle={() => setSidebarOpen(true)} />
              <main className="flex-1 mt-16 p-6 lg:p-12 flex items-center justify-center">
                <div className="max-w-md w-full bg-white border border-neutral-200 rounded-xl p-8 text-center shadow-xs">
                  <div className="w-12 h-12 rounded-full bg-neutral-100 flex items-center justify-center mx-auto mb-4 text-neutral-600">
                    <ShieldAlert className="w-6 h-6" />
                  </div>
                  <h2 className="text-lg font-bold text-neutral-900 mb-2">No Dashboard Access</h2>
                  <p className="text-sm text-neutral-600 mb-6">
                    Your staff account does not have access to view this section. Please contact your store owner (SUPER_ADMIN) to update your role permissions.
                  </p>
                </div>
              </main>
            </div>
          </div>
        </ProtectedRoute>
      );
    }

    // Redirecting back to /admin or first allowed route
    return (
      <ProtectedRoute allowedRoles={["ADMIN", "SUPER_ADMIN"]}>
        <div className="admin-theme min-h-screen flex flex-col items-center justify-center bg-background gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
          <span className="font-mono text-xs uppercase tracking-wider text-neutral-500">
            Redirecting...
          </span>
        </div>
      </ProtectedRoute>
    );
  }

  return (
    <ProtectedRoute allowedRoles={["ADMIN", "SUPER_ADMIN"]}>
      <div className="admin-theme bg-background text-on-background font-body-md text-body-md min-h-screen flex w-full overflow-x-hidden">
        {/* Instant Route Navigation Loading Bar */}
        {isNavigating && (
          <div className="fixed top-0 left-0 right-0 z-[100] h-1 bg-primary/20 overflow-hidden pointer-events-none">
            <div className="h-full bg-primary w-2/5 animate-shimmer" />
            <div className="absolute top-2.5 right-4 bg-primary text-on-primary px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold shadow-md flex items-center gap-1.5 animate-pulse">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>Loading...</span>
            </div>
          </div>
        )}

        {/* SideNavBar */}
        <AdminSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />

        {/* Main Workspace Area */}
        <div className="flex-1 flex flex-col lg:ml-64 relative min-w-0 w-full overflow-x-hidden">
          {/* TopNavBar */}
          <AdminHeader onMenuToggle={() => setSidebarOpen(true)} />

          {/* Main Content Canvas */}
          <main className="flex-1 mt-16 p-3.5 sm:p-4 md:p-6 lg:p-8 bg-background min-w-0 w-full">
            <div className="max-w-container-max mx-auto min-w-0 w-full">
              {children}
            </div>
          </main>
        </div>
      </div>
    </ProtectedRoute>
  );
}
