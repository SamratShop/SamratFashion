import { api } from "@/lib/api";
import { clearAdminPermissionsCache } from "@/lib/adminPermissions";
import { useCartStore } from "@/store/useCartStore";
import { useWishlistStore } from "@/store/useWishlistStore";
import { useOrderStore } from "@/store/useOrderStore";
import { useAddressStore } from "@/store/useAddressStore";
import { useAuthStore } from "@/store/useAuthStore";

const EMPTY_SUMMARY = { subtotal: 0, discount: 0, shipping: 0, tax: 0, total: 0 };

/**
 * Clears all per-user client state across all stores (auth, cart, wishlist,
 * orders, addresses, and cached admin permissions) so nothing leaks across
 * accounts or tabs after logout.
 */
export function clearAllUserState(): void {
  if (typeof window !== "undefined") {
    localStorage.removeItem("accessToken");
  }
  delete api.defaults.headers.common.Authorization;
  clearAdminPermissionsCache();
  useCartStore.setState({ items: [], coupon: null, summary: EMPTY_SUMMARY, error: null });
  useWishlistStore.setState({ items: [], error: null });
  useOrderStore.setState({ orders: [], currentOrder: null, error: null });
  useAddressStore.setState({ addresses: [], error: null });
  useAuthStore.setState({ user: null, isAuthenticated: false });
}
