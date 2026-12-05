import { create } from "zustand";
import { api } from "@/lib/api";
import { clearAdminPermissionsCache } from "@/lib/adminPermissions";
import { useCartStore } from "@/store/useCartStore";
import { useWishlistStore } from "@/store/useWishlistStore";

export interface User {
  id: string;
  name: string;
  email: string;
  phone?: string;
  role: string;
  status: string;
  avatar?: string;
  emailVerified: boolean;
  phoneVerified: boolean;
  authProvider?: string;
}

export const isUserVerified = (
  user: { emailVerified?: boolean } | null | undefined
): boolean => Boolean(user?.emailVerified);

interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  setUser: (user: User | null) => void;
  setLoading: (isLoading: boolean) => void;
  logout: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  isAuthenticated: false,
  isLoading: true, // starts loading until initialization completes
  setUser: (user) => set({ user, isAuthenticated: !!user }),
  setLoading: (isLoading) => set({ isLoading }),
  logout: async () => {
    if (typeof window !== "undefined") {
      try {
        await api.post("/auth/logout");
      } catch {
        // Retry once on transient network failure before giving up
        await api.post("/auth/logout");
      }
      localStorage.removeItem("accessToken");
      api.defaults.headers.common.Authorization = undefined;
      window.dispatchEvent(new Event("auth-logged-out"));
    }
    clearAdminPermissionsCache();
    // Wipe any per-user local data so it never leaks to the next account on this device.
    useCartStore.setState({
      items: [],
      coupon: null,
      summary: { subtotal: 0, discount: 0, shipping: 0, tax: 0, total: 0 },
      error: null,
    });
    useWishlistStore.setState({ items: [], error: null });
    set({ user: null, isAuthenticated: false });
  },
}));
