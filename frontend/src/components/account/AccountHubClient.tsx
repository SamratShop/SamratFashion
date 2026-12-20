"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import {
  Mail,
  Phone,
  PhoneCall,
  Pencil,
  LogOut,
  Package,
  Tag,
  MapPin,
  Star,
  Heart,
  CircleHelp,
} from "lucide-react";
import { useAuthStore } from "@/store/useAuthStore";
import { countActiveCustomerOrders } from "@/lib/orderStatus";
import { useWishlistStore } from "@/store/useWishlistStore";
import { useAddressStore } from "@/store/useAddressStore";
import { useOrderStore } from "@/store/useOrderStore";
import { SignInRequiredState } from "@/components/auth/SignInRequiredState";
import { SetPasswordCard } from "@/components/account/SetPasswordCard";
import { useAuthFeatures } from "@/lib/useAuthFeatures";
import { LoyaltySection } from "@/components/account/LoyaltySection";
import { DevicesSection } from "@/components/account/DevicesSection";
import { api } from "@/lib/api";

const EditProfileModal = dynamic(
  () => import("./EditProfileModal").then((m) => m.EditProfileModal),
  { ssr: false }
);

export default function AccountHubClient() {
  const router = useRouter();
  const { user, isAuthenticated, isLoading: authLoading, logout } = useAuthStore();
  const { whatsappOtpEnabled } = useAuthFeatures();
  const wishlistItems = useWishlistStore((state) => state.items);
  const { addresses, fetchAddresses } = useAddressStore();

  const [ordersCount, setOrdersCount] = useState<number>(0);
  const [reviewsCount, setReviewsCount] = useState<number>(0);
  const [isDataLoading, setIsDataLoading] = useState(true);

  // Profile Edit Modal State
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);

  // Fetch Account Summary Data
  useEffect(() => {
    async function fetchAccountData() {
      if (!isAuthenticated) return;
      setIsDataLoading(true);
      fetchAddresses();

      const cachedOrders = useOrderStore.getState().orders;
      const cachedActiveCount = useOrderStore.getState().activeOrdersCount;
      const ordersPromise =
        cachedOrders && cachedOrders.length > 0
          ? Promise.resolve({
              count: cachedActiveCount > 0 ? cachedActiveCount : countActiveCustomerOrders(cachedOrders),
            })
          : api.get("/orders?limit=1").then((res) => {
              const total =
                res.data?.pagination?.activeTotal ??
                (Array.isArray(res.data?.data)
                  ? countActiveCustomerOrders(res.data.data)
                  : res.data?.pagination?.total ?? 0);
              return { count: total };
            });

      try {
        const [ordersRes, reviewsRes] = await Promise.allSettled([
          ordersPromise,
          api.get("/reviews/my-reviews"),
        ]);

        if (ordersRes.status === "fulfilled") {
          setOrdersCount(ordersRes.value.count);
        }
        if (
          reviewsRes.status === "fulfilled" &&
          (reviewsRes.value.data?.success || reviewsRes.value.data?.status === "success")
        ) {
          const rvs = reviewsRes.value.data.data;
          const count = Array.isArray(rvs)
            ? rvs.length
            : Array.isArray(rvs?.reviews)
            ? rvs.reviews.length
            : 0;
          setReviewsCount(count);
        }
      } catch (err) {
        console.error("Failed to load account summary stats", err);
      } finally {
        setIsDataLoading(false);
      }
    }
    fetchAccountData();
  }, [isAuthenticated, fetchAddresses]);

  if (authLoading || (isAuthenticated && isDataLoading)) {
    return (
      <div className="w-full max-w-5xl mx-auto flex flex-col space-y-6 sm:space-y-8 pb-8 sm:pb-12 lg:pb-8 animate-pulse min-h-[820px]">
        {/* Header Profile Summary Card Skeleton */}
        <div className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-6 md:p-8 shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-6 min-h-[140px]">
          <div className="flex items-center gap-5 w-full md:w-auto">
            <div className="w-16 h-16 rounded-full bg-surface-container shrink-0" />
            <div className="space-y-2 flex-1 min-w-0">
              <div className="h-9 md:h-10 w-56 max-w-full bg-surface-container rounded" />
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 min-h-[40px]">
                <div className="h-4 w-36 bg-surface-container rounded" />
                <div className="h-4 w-28 bg-surface-container rounded" />
                <div className="h-4 w-24 bg-surface-container rounded-full" />
              </div>
            </div>
          </div>
          <div className="flex items-center w-full md:w-auto shrink-0">
            <div className="h-10 bg-surface-container rounded-xl w-full md:w-32" />
          </div>
        </div>

        {/* Stat Cards Skeleton */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="bg-surface-container-lowest p-4 sm:p-5 rounded-2xl border border-outline-variant/20 shadow-sm min-h-[96px] h-[96px] flex flex-col justify-between">
              <div className="h-3 w-16 bg-surface-container rounded mb-1" />
              <div className="h-8 w-12 bg-surface-container rounded" />
            </div>
          ))}
        </div>

        {/* Service Cards Skeleton */}
        <div>
          <div className="h-7 w-48 bg-surface-container rounded mb-6" />
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-6 shadow-sm flex items-start gap-4 min-h-[136px]">
                <div className="w-12 h-12 rounded-xl bg-surface-container shrink-0" />
                <div className="space-y-2 flex-1">
                  <div className="h-5 w-28 bg-surface-container rounded" />
                  <div className="h-3 w-full bg-surface-container rounded" />
                  <div className="h-3 w-3/4 bg-surface-container rounded" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <SignInRequiredState context="account" redirectPath="/account" />;
  }

  const initials = user?.name
    ? user.name
        .split(" ")
        .map((n) => n[0])
        .join("")
        .toUpperCase()
        .slice(0, 2)
    : "CU";

  return (
    <div className="w-full max-w-5xl mx-auto flex flex-col space-y-6 sm:space-y-8 pb-8 sm:pb-12 lg:pb-8 min-h-[620px]">
        {/* Header Profile Summary Card (Stitch Match) */}
        <div className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-4 sm:p-6 md:p-8 shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-5 md:gap-6 min-h-[140px] overflow-hidden">
          <div className="flex items-center gap-4 sm:gap-5 w-full min-w-0">
            <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-primary text-on-primary font-display-lg text-xl sm:text-2xl font-bold flex items-center justify-center shadow-md flex-shrink-0">
              {initials}
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="font-headline-lg text-xl sm:text-2xl md:text-3xl font-bold text-on-surface [overflow-wrap:anywhere]">
                Welcome back, {user?.name || "Customer"}!
              </h1>
              <div className="text-xs text-on-surface-variant font-sans mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 min-h-[40px]">
                {user?.email ? (
                  <span className="flex items-center gap-1 min-w-0 max-w-full">
                    <Mail className="w-[15px] h-[15px] shrink-0" />
                    <span className="truncate">{user.email}</span>
                  </span>
                ) : null}

                <span className="inline-flex items-center min-h-[20px] shrink-0">
                  {user?.phone ? (
                    <span className="flex items-center gap-1.5 font-sans font-medium text-on-surface">
                      <Phone className="w-[15px] h-[15px] shrink-0" />
                      <span>{user.phone}</span>
                      {user.phoneVerified ? (
                        <span className="bg-emerald-100 text-emerald-800 text-[10px] font-bold px-1.5 py-0.5 rounded-full uppercase">
                          Verified
                        </span>
                      ) : whatsappOtpEnabled && (!user.role || user.role === "CUSTOMER") ? (
                        <button
                          type="button"
                          onClick={() => setIsEditModalOpen(true)}
                          className="text-primary hover:underline text-[10px] font-bold uppercase cursor-pointer"
                        >
                          Verify
                        </button>
                      ) : null}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setIsEditModalOpen(true)}
                      className="text-primary hover:underline flex items-center gap-1 font-semibold cursor-pointer whitespace-nowrap"
                    >
                      <PhoneCall className="w-[15px] h-[15px] shrink-0" />
                      + Add Mobile Number
                    </button>
                  )}
                </span>

                <span className="inline-flex items-center min-h-[20px]">
                  {(user?.role && user.role !== "CUSTOMER" ? user?.emailVerified : user?.emailVerified || user?.phoneVerified) ? (
                    <span className="bg-emerald-100 text-emerald-800 text-[10px] font-bold px-2 py-0.5 rounded-full uppercase">
                      Verified Account
                    </span>
                  ) : user?.email?.toLowerCase().endsWith(".local") ? (
                    <span className="bg-surface-container-low text-on-surface-variant text-[10px] font-bold px-2 py-0.5 rounded-full uppercase">
                      Internal Account
                    </span>
                  ) : user?.email ? (
                    <Link
                      href={`/verify-email?email=${encodeURIComponent(user.email)}`}
                      className="bg-amber-100 text-amber-800 hover:bg-amber-200 text-[10px] font-bold px-2 py-0.5 rounded-full uppercase transition-colors"
                    >
                      Unverified — Verify Now
                    </Link>
                  ) : (
                    <span className="bg-amber-100 text-amber-800 text-[10px] font-bold px-2 py-0.5 rounded-full uppercase">
                      Unverified Account
                    </span>
                  )}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center w-full md:w-auto shrink-0">
            <button
              type="button"
              onClick={() => setIsEditModalOpen(true)}
              className="w-full md:w-auto px-4 py-2.5 bg-on-surface text-white font-sans text-xs font-bold rounded-xl hover:bg-secondary active:scale-[0.97] transition-[background-color,transform] duration-150 ease-out flex items-center justify-center gap-2 cursor-pointer shadow-xs whitespace-nowrap"
            >
              <Pencil className="w-4 h-4" />
              Edit Profile
            </button>
          </div>
        </div>

        {/* Edit Profile Modal - Lazy Loaded */}
        <EditProfileModal
          isOpen={isEditModalOpen}
          onClose={() => setIsEditModalOpen(false)}
          user={user}
        />

        {/* Set Password Section (only when account has no password & OTP is enabled) */}
        <SetPasswordCard />

        {/* Loyalty Points & Influencer Partner Dashboard */}
        <LoyaltySection />

        {/* Quick Stats Grid: 2 cols on mobile, 4 cols on desktop */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <Link href="/account/orders" className="bg-surface-container-lowest p-4 sm:p-5 rounded-2xl border border-outline-variant/20 shadow-sm hover:border-on-surface transition-colors group min-h-[96px] h-[96px] flex flex-col justify-between">
            <p className="text-xs font-sans text-on-surface-variant uppercase font-bold mb-1">Orders</p>
            <div className="text-2xl font-bold text-on-surface group-hover:text-on-surface transition-colors tabular-nums h-8 flex items-center">
              {isDataLoading ? (
                <span className="inline-block h-7 w-10 rounded bg-surface-container-high animate-pulse align-middle" aria-label="Loading orders count" />
              ) : (
                ordersCount
              )}
            </div>
          </Link>

          <Link href="/account/addresses" className="bg-surface-container-lowest p-4 sm:p-5 rounded-2xl border border-outline-variant/20 shadow-sm hover:border-on-surface transition-colors group min-h-[96px] h-[96px] flex flex-col justify-between">
            <p className="text-xs font-sans text-on-surface-variant uppercase font-bold mb-1">Addresses</p>
            <p className="text-2xl font-bold text-on-surface group-hover:text-on-surface transition-colors tabular-nums h-8 flex items-center">
              {addresses.length}
            </p>
          </Link>

          <Link href="/account/wishlist" className="bg-surface-container-lowest p-4 sm:p-5 rounded-2xl border border-outline-variant/20 shadow-sm hover:border-on-surface transition-colors group min-h-[96px] h-[96px] flex flex-col justify-between">
            <p className="text-xs font-sans text-on-surface-variant uppercase font-bold mb-1">Wishlist</p>
            <p className="text-2xl font-bold text-on-surface group-hover:text-on-surface transition-colors tabular-nums h-8 flex items-center">
              {wishlistItems.length}
            </p>
          </Link>

          <Link href="/account/reviews" className="bg-surface-container-lowest p-4 sm:p-5 rounded-2xl border border-outline-variant/20 shadow-sm hover:border-on-surface transition-colors group min-h-[96px] h-[96px] flex flex-col justify-between">
            <p className="text-xs font-sans text-on-surface-variant uppercase font-bold mb-1">Reviews</p>
            <div className="text-2xl font-bold text-on-surface group-hover:text-on-surface transition-colors tabular-nums h-8 flex items-center">
              {isDataLoading ? (
                <span className="inline-block h-7 w-10 rounded bg-surface-container-high animate-pulse align-middle" aria-label="Loading reviews count" />
              ) : (
                reviewsCount
              )}
            </div>
          </Link>
        </div>

        {/* Account Dashboard Navigation Cards */}
        <div>
          <h2 className="font-headline-sm text-xl font-bold text-on-surface mb-6">Account Services</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {/* My Orders */}
            <Link
              href="/account/orders"
              className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-6 shadow-sm hover:shadow-md hover:border-primary/40 transition-[box-shadow,border-color] flex items-start gap-4 group min-h-[136px]"
            >
              <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0 group-hover:bg-primary group-hover:text-on-primary transition-colors">
                <Package className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-bold text-base text-on-surface group-hover:text-primary transition-colors">My Orders</h3>
                <p className="text-xs text-on-surface-variant mt-1">Track active shipments, view invoice receipts, and request returns.</p>
              </div>
            </Link>

            {/* Special Offers & Coupons */}
            <Link
              href="/offers"
              className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-6 shadow-sm hover:shadow-md hover:border-primary/40 transition-[box-shadow,border-color] flex items-start gap-4 group min-h-[136px]"
            >
              <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0 group-hover:bg-primary group-hover:text-on-primary transition-colors">
                <Tag className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-bold text-base text-on-surface group-hover:text-primary transition-colors">Offers &amp; Discounts</h3>
                <p className="text-xs text-on-surface-variant mt-1">Discover active discount campaigns, promotional vouchers, and member savings.</p>
              </div>
            </Link>

            {/* Address Book */}
            <Link
              href="/account/addresses"
              className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-6 shadow-sm hover:shadow-md hover:border-primary/40 transition-[box-shadow,border-color] flex items-start gap-4 group min-h-[136px]"
            >
              <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0 group-hover:bg-primary group-hover:text-on-primary transition-colors">
                <MapPin className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-bold text-base text-on-surface group-hover:text-primary transition-colors">Address Book</h3>
                <p className="text-xs text-on-surface-variant mt-1">Manage saved shipping addresses for faster 1-click checkout.</p>
              </div>
            </Link>

            {/* My Reviews */}
            <Link
              href="/account/reviews"
              className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-6 shadow-sm hover:shadow-md hover:border-primary/40 transition-[box-shadow,border-color] flex items-start gap-4 group min-h-[136px]"
            >
              <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0 group-hover:bg-primary group-hover:text-on-primary transition-colors">
                <Star className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-bold text-base text-on-surface group-hover:text-primary transition-colors">My Reviews</h3>
                <p className="text-xs text-on-surface-variant mt-1">Write product reviews for delivered purchases and upload photo showcases.</p>
              </div>
            </Link>

            {/* Wishlist */}
            <Link
              href="/account/wishlist"
              className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-6 shadow-sm hover:shadow-md hover:border-primary/40 transition-[box-shadow,border-color] flex items-start gap-4 group min-h-[136px]"
            >
              <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0 group-hover:bg-primary group-hover:text-on-primary transition-colors">
                <Heart className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-bold text-base text-on-surface group-hover:text-primary transition-colors">Saved Wishlist</h3>
                <p className="text-xs text-on-surface-variant mt-1">View saved tailored menswear, Nehru jackets, and kurta pieces.</p>
              </div>
            </Link>

            {/* Support Center */}
            <Link
              href="/support"
              className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-6 shadow-sm hover:shadow-md hover:border-primary/40 transition-[box-shadow,border-color] flex items-start gap-4 group min-h-[136px]"
            >
              <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0 group-hover:bg-primary group-hover:text-on-primary transition-colors">
                <CircleHelp className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-bold text-base text-on-surface group-hover:text-primary transition-colors">Customer Support</h3>
                <p className="text-xs text-on-surface-variant mt-1">Submit support tickets, view inquiry status, and get help from customer care.</p>
              </div>
            </Link>
          </div>
        </div>

        {/* Logged-in Devices (collapsed by default at the bottom of Account) */}
        <DevicesSection />

        {/* Bottom Sign Out Action */}
        <div className="pt-2 flex justify-center sm:justify-end">
          <button
            type="button"
            onClick={async () => {
              try {
                await logout();
                router.push("/login");
              } catch {
                // Keep local state intact if server logout fails after retry
              }
            }}
            className="w-full sm:w-auto px-6 py-3 border border-outline-variant text-error font-sans text-xs font-bold rounded-xl hover:bg-error-container/10 active:scale-[0.97] transition-[background-color,border-color,transform] duration-150 ease-out flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </div>
  );
}
