"use client";

import { useCartStore } from "@/store/useCartStore";
import { useWishlistStore } from "@/store/useWishlistStore";
import { subscribeToSync, publish } from "@/lib/crossTabChannel";
import { clearAllUserState } from "@/lib/clearUserState";

let initialized = false;

/**
 * Start live cross-tab sync. Call once per tab (idempotent).
 *
 * Loop safety: a tab only PUBLISHES after a user-initiated local mutation (see the
 * stores); when it RECEIVES a message it silently re-fetches from the server — the
 * single source of truth — and never republishes, so there is no feedback loop.
 */
export function initCrossTabSync(): void {
  if (initialized) return;
  initialized = true;

  subscribeToSync((message) => {
    switch (message?.type) {
      case "cart-changed":
        void useCartStore.getState().fetchCart();
        break;
      case "wishlist-changed":
        void useWishlistStore.getState().fetchWishlist();
        break;
      case "auth-logged-out":
        // Wipe all per-user local state in this tab and leave protected pages.
        clearAllUserState();
        if (typeof window !== "undefined") {
          const p = window.location.pathname || "";
          if (p.startsWith("/account") || p.startsWith("/checkout") || p.startsWith("/admin")) {
            window.location.assign("/login");
          }
        }
        break;
    }
  });

  if (typeof window !== "undefined") {
    // Propagate a local logout to sibling tabs.
    window.addEventListener("auth-logged-out", () => publish({ type: "auth-logged-out" }));
  }
}