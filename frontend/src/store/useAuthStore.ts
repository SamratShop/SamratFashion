import { create } from "zustand";
import { api } from "@/lib/api";
import { clearAllUserState } from "@/lib/clearUserState";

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
  hasPassword?: boolean;
  authProvider?: string;
}

export const isUserVerified = (
  user: { emailVerified?: boolean; phoneVerified?: boolean; role?: string } | null | undefined
): boolean => {
  if (!user) return false;
  if (user.role && user.role !== "CUSTOMER") {
    return Boolean(user.emailVerified);
  }
  return Boolean(user.emailVerified || user.phoneVerified);
};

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
    try {
      if (typeof window !== "undefined") {
        try {
          await api.post("/auth/logout");
        } catch {
          // Retry once on transient network failure before giving up
          await api.post("/auth/logout").catch(() => {});
        }
      }
    } finally {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("auth-logged-out"));
      }
      clearAllUserState();
    }
  },
}));
