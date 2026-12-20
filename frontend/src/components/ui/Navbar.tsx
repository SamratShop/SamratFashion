"use client";

import Link from "next/link";
import Image from "next/image";
import { useRouter, usePathname } from "next/navigation";
import {
  Search,
  User,
  Heart,
  ShoppingBag,
  Home,
  ChevronDown,
  Menu,
  X,
  Sparkles,
  ArrowRight,
  Loader2,
} from "lucide-react";
import { useCartStore } from "@/store/useCartStore";
import { useWishlistStore } from "@/store/useWishlistStore";
import { useAuthStore } from "@/store/useAuthStore";
import { useEffect, useState, useMemo, useRef } from "react";
import { CategoryItem, getActiveCategories, filterStorefrontCategories } from "@/lib/catalog";
import { api } from "@/lib/api";
import { useStoreSettings } from "@/lib/useStoreSettings";
import {
  formatFreeShippingRule,
  STORE_DISPATCH_PROMISE,
  STORE_STUDIO_LOCATION_SHORT,
} from "@/lib/storeSettingsDefaults";
import { NotificationBell } from "@/components/notifications/NotificationBell";
import { m, AnimatePresence } from "motion/react";
import { FLY_LANDED_EVENT, type FlyLandedDetail } from "@/components/catalog/FlyToTarget";

export function Navbar({
  categories = [],
  initialAnnouncementBanner,
}: {
  categories?: CategoryItem[];
  initialAnnouncementBanner?: { title: string; subtitle?: string; ctaUrl?: string } | null;
}) {
  const { isAuthenticated, isLoading: authLoading } = useAuthStore();
  const { freeShippingThreshold } = useStoreSettings();
  const cartItems = useCartStore((state) => state.items);
  const wishlistItems = useWishlistStore((state) => state.items);

  // Hydration fix for counts
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const isGuest = mounted && !authLoading && !isAuthenticated;
  const cartCount = mounted && isAuthenticated
    ? cartItems
        .filter((item) => item.isAvailable !== false)
        .reduce((acc, item) => acc + item.quantity, 0)
    : 0;
  const wishlistCount = mounted && isAuthenticated ? wishlistItems.length : 0;
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const router = useRouter();
  const pathname = usePathname();
  const [categoryList, setCategoryList] = useState<CategoryItem[]>(categories);
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [openDropdownId, setOpenDropdownId] = useState<string | null>(null);
  const [openMobileCategories, setOpenMobileCategories] = useState<string[]>([]);
  const [announcementBanner, setAnnouncementBanner] = useState<{ title: string; subtitle?: string; ctaUrl?: string } | null>(
    initialAnnouncementBanner ?? null
  );
  const [isHeaderHidden, setIsHeaderHidden] = useState(false);
  const lastScrollYRef = useRef(0);
  const [bagPulse, setBagPulse] = useState<{ active: boolean; reducedMotion: boolean }>({ active: false, reducedMotion: false });
  const [wishlistPulse, setWishlistPulse] = useState<{ active: boolean; reducedMotion: boolean }>({ active: false, reducedMotion: false });
  const [pendingBottomNav, setPendingBottomNav] = useState<string | null>(null);

  useEffect(() => {
    setPendingBottomNav(null);
  }, [pathname]);

  useEffect(() => {
    if (!pendingBottomNav) return;
    const timer = setTimeout(() => setPendingBottomNav(null), 8000);
    return () => clearTimeout(timer);
  }, [pendingBottomNav]);

  useEffect(() => {
    let bagTimer: number | undefined;
    let wishlistTimer: number | undefined;

    const handleFlyLanded = (event: Event) => {
      const detail = (event as CustomEvent<FlyLandedDetail>).detail;
      if (!detail) return;

      if (detail.target === "cart-bag") {
        window.clearTimeout(bagTimer);
        setBagPulse({ active: true, reducedMotion: Boolean(detail.reducedMotion) });
        bagTimer = window.setTimeout(() => {
          setBagPulse((prev) => ({ ...prev, active: false }));
        }, 320);
      } else if (detail.target === "wishlist-heart") {
        window.clearTimeout(wishlistTimer);
        setWishlistPulse({ active: true, reducedMotion: Boolean(detail.reducedMotion) });
        wishlistTimer = window.setTimeout(() => {
          setWishlistPulse((prev) => ({ ...prev, active: false }));
        }, 320);
      }
    };

    window.addEventListener(FLY_LANDED_EVENT, handleFlyLanded);
    return () => {
      window.removeEventListener(FLY_LANDED_EVENT, handleFlyLanded);
      window.clearTimeout(bagTimer);
      window.clearTimeout(wishlistTimer);
    };
  }, []);

  const toggleMobileCategory = (catId: string) => {
    setOpenMobileCategories((prev) =>
      prev.includes(catId) ? prev.filter((id) => id !== catId) : [...prev, catId]
    );
  };

  // Fetch active announcement bar banner only if not already provided by SSR layout
  useEffect(() => {
    if (initialAnnouncementBanner !== undefined) return;
    async function fetchAnnouncement() {
      try {
        const res = await api.get("/catalog/banners?position=ANNOUNCEMENT_BAR");
        if (res.data?.success && Array.isArray(res.data?.data) && res.data.data.length > 0) {
          setAnnouncementBanner(res.data.data[0]);
        }
      } catch {
        // Silent fallback
      }
    }
    fetchAnnouncement();
  }, [initialAnnouncementBanner]);
  // Prevent background scroll when mobile drawer is open
  useEffect(() => {
    if (isMobileDrawerOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isMobileDrawerOpen]);

  // Auto close mobile drawer on route navigation
  useEffect(() => {
    setIsMobileDrawerOpen(false);
    setIsSearchOpen(false);
    setIsHeaderHidden(false);
    lastScrollYRef.current = 0;
  }, [pathname]);

  // Smart scroll-up reveal: hide navbar on downward scroll, reveal immediately on upward scroll
  useEffect(() => {
    if (isSearchOpen || isMobileDrawerOpen || openDropdownId !== null) {
      setIsHeaderHidden(false);
      return;
    }

    lastScrollYRef.current = Math.max(0, window.scrollY);

    const handleScroll = () => {
      const currentY = Math.max(0, window.scrollY);
      const delta = currentY - lastScrollYRef.current;

      if (currentY <= 72) {
        setIsHeaderHidden((prev) => (prev ? false : prev));
        lastScrollYRef.current = currentY;
      } else if (delta > 8) {
        setIsHeaderHidden((prev) => (prev ? prev : true));
        lastScrollYRef.current = currentY;
      } else if (delta < -4) {
        setIsHeaderHidden((prev) => (prev ? false : prev));
        lastScrollYRef.current = currentY;
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, [isSearchOpen, isMobileDrawerOpen, openDropdownId]);
  useEffect(() => {
    if (categories && categories.length > 0) {
      setCategoryList(categories);
    } else {
      getActiveCategories().then((res) => {
        if (res && res.length > 0) setCategoryList(res);
      });
    }
  }, [categories]);

  // Generic Hierarchy: Active, Populated Root Categories and Subcategories
  const { rootCategories, subcategoriesByParentId } = useMemo(() => {
    const storefrontCats = filterStorefrontCategories(categoryList);

    const roots = storefrontCats
      .filter((c) => !c.parentCategory)
      .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));

    const childrenMap = new Map<string, CategoryItem[]>();

    for (const c of storefrontCats) {
      if (c.parentCategory) {
        const parentRef = c.parentCategory;
        const parentId = typeof parentRef === "object" && parentRef !== null ? parentRef._id : parentRef;
        const parentStatus = typeof parentRef === "object" && parentRef !== null ? parentRef.status : "ACTIVE";

        if (parentStatus !== "INACTIVE" && parentId) {
          const list = childrenMap.get(parentId.toString()) || [];
          list.push(c);
          childrenMap.set(parentId.toString(), list);
        }
      }
    }

    childrenMap.forEach((list) => list.sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0)));

    return { rootCategories: roots, subcategoriesByParentId: childrenMap };
  }, [categoryList]);

  // Generic URL Resolver
  const getCategoryHref = (cat: CategoryItem) => `/shop?category=${encodeURIComponent(cat.slug)}`;


  // Hide persistent bottom tabs on focused funnels, checkout, & auth pages
  const isPdpPage = pathname.startsWith("/shop/") && pathname !== "/shop";
  const isCheckoutPage = pathname.startsWith("/checkout");
  const isCartPage = pathname.startsWith("/cart");
  const isAuthPage =
    pathname === "/login" ||
    pathname === "/register" ||
    pathname === "/forgot-password" ||
    pathname === "/reset-password" ||
    pathname === "/verify-email";
  const hideBottomNav = isPdpPage || isCheckoutPage || isCartPage || isAuthPage;

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    router.push(`/shop?search=${encodeURIComponent(searchQuery.trim())}`);
    setIsSearchOpen(false);
    setIsMobileDrawerOpen(false);
  };
  return (
    <>
      {/* Announcement Bar */}
      <div className="bg-on-surface text-surface-dim py-2 px-4 text-center font-sans text-xs tracking-[0.08em] uppercase border-b border-on-secondary-fixed-variant/60">
        <div className="max-w-container-max mx-auto flex justify-between items-center px-margin-mobile md:px-margin-desktop">
          <span className="hidden md:inline text-secondary-fixed-dim">{STORE_STUDIO_LOCATION_SHORT}</span>
          {announcementBanner ? (
            <Link
              href={announcementBanner.ctaUrl || "/offers"}
              className="font-semibold text-inverse-on-surface mx-auto md:mx-0 hover:text-brand-border transition-colors inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-center"
            >
              <span className="whitespace-nowrap">{announcementBanner.title}</span>
              {announcementBanner.subtitle && (
                <>
                  <span className="text-secondary-fixed-dim/60 font-normal hidden sm:inline select-none" aria-hidden="true">&bull;</span>
                  <span className="text-secondary-fixed-dim font-normal hidden sm:inline whitespace-nowrap">{announcementBanner.subtitle}</span>
                </>
              )}
            </Link>
          ) : (
            <span className="font-semibold text-inverse-on-surface mx-auto md:mx-0 inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-center leading-normal">
              <span className="whitespace-nowrap">
                {formatFreeShippingRule(freeShippingThreshold, { uppercase: true })}
              </span>
              <span className="text-secondary-fixed-dim/60 font-normal select-none" aria-hidden="true">&bull;</span>
              <span className="whitespace-nowrap">PAN-INDIA EXPRESS DISPATCH</span>
            </span>
          )}
          <span className="hidden md:inline text-secondary-fixed-dim">{STORE_DISPATCH_PROMISE.toUpperCase()}</span>
        </div>
      </div>

      {/* TopNavBar */}
      <header
        className={`bg-surface/95 backdrop-blur-md text-on-surface sticky top-0 z-50 border-b border-outline-variant/30 w-full transition-[transform,background-color] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none ${
          isHeaderHidden ? "-translate-y-full pointer-events-none" : "translate-y-0"
        }`}
      >
        <div className="flex justify-between items-center w-full px-margin-mobile md:px-margin-desktop py-3.5 max-w-container-max mx-auto">
          <div className="flex items-center gap-2">
            {/* Mobile Hamburger Drawer Trigger */}
            <button
              type="button"
              onClick={() => setIsMobileDrawerOpen(true)}
              aria-label="Open mobile navigation menu"
              className="w-12 h-12 -ml-2 text-on-surface hover:bg-surface-container rounded-lg lg:hidden active:scale-95 transition-all flex items-center justify-center touch-target-base"
            >
              <Menu className="w-5 h-5" />
            </button>

            {/* Brand */}
            <Link href="/" className="flex items-center shrink-0">
              <Image
                src="/logo.png"
                alt="Virasat Club"
                width={2091}
                height={525}
                sizes="160px"
                priority
                className="hidden lg:block h-10 w-auto"
              />
              <Image
                src="/logo-monogram.png"
                alt="Virasat Club"
                width={1233}
                height={1077}
                sizes="37px"
                priority
                className="block lg:hidden h-8 w-auto"
              />
            </Link>
          </div>
          {/* Navigation Links (Desktop) */}
          <nav className="hidden lg:flex gap-7 items-center font-body-sm text-[13px] tracking-wide uppercase font-semibold">
            <Link
              href="/shop"
              className={`transition-colors py-1 hover:text-primary ${
                pathname === "/shop" && (!mounted || !window.location.search.includes("t-shirt"))
                  ? "text-primary border-b-2 border-primary"
                  : "text-on-surface-variant"
              }`}
            >
              Shop All
            </Link>

            {/* Generic Root Categories & Dropdowns */}
            {rootCategories.map((root) => {
              const children = subcategoriesByParentId.get(root._id) || [];
              const rootHref = getCategoryHref(root);
              const isOpen = openDropdownId === root._id;
              const isRootActive =
                pathname === "/shop" && mounted && window.location.search.includes(root.slug);

              if (children.length === 0) {
                return (
                  <Link
                    key={root._id}
                    href={rootHref}
                    className={`transition-colors py-1 hover:text-primary ${
                      isRootActive ? "text-primary border-b-2 border-primary" : "text-on-surface-variant"
                    }`}
                  >
                    {root.name}
                  </Link>
                );
              }

              return (
                <div
                  key={root._id}
                  className="relative group py-1"
                  onMouseEnter={() => setOpenDropdownId(root._id)}
                  onMouseLeave={() => setOpenDropdownId(null)}
                >
                  <Link
                    href={rootHref}
                    className={`transition-colors flex items-center gap-1 hover:text-primary ${
                      isRootActive ? "text-primary border-b-2 border-primary" : "text-on-surface-variant"
                    }`}
                  >
                    <span>{root.name}</span>
                    <ChevronDown className="w-3.5 h-3.5 opacity-70 group-hover:rotate-180 transition-transform duration-200" />
                  </Link>

                  <AnimatePresence>
                    {isOpen && (
                      <m.div
                        initial={{ opacity: 0, y: 8, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 6, scale: 0.98 }}
                        transition={{ duration: 0.18, ease: "easeOut" }}
                        className="absolute top-full left-0 mt-1 min-w-[210px] bg-surface-container-lowest border border-outline-variant/30 rounded-2xl shadow-xl p-2 z-50"
                      >
                        <Link
                          href={rootHref}
                          className="block px-3 py-2 text-xs font-bold text-primary hover:bg-surface-container-low rounded-xl transition-colors"
                        >
                          All {root.name} &rarr;
                        </Link>
                        <div className="my-1 border-t border-outline-variant/20" />
                        {children.map((sub) => (
                          <Link
                            key={sub._id}
                            href={getCategoryHref(sub)}
                            className="block px-3 py-2 text-xs font-medium text-on-surface hover:text-primary hover:bg-surface-container-low rounded-xl transition-colors"
                          >
                            {sub.name}
                          </Link>
                        ))}
                      </m.div>
                    )}
                  </AnimatePresence>
                </div>
              );
            })}
            {/* Offers & Discounts Link */}
            <Link
              href="/offers"
              className={`transition-colors py-1 hover:text-primary ${
                pathname.startsWith("/offers")
                  ? "text-primary border-b-2 border-primary font-bold"
                  : "text-on-surface-variant"
              }`}
            >
              Offers
            </Link>
          </nav>

          {/* Action Icons */}
          <div className="flex items-center gap-2 md:gap-3 text-on-surface">
            <button
              onClick={() => setIsSearchOpen(!isSearchOpen)}
              aria-label="Search catalog"
              className="w-12 h-12 flex items-center justify-center text-on-surface-variant hover:text-on-surface hover:bg-surface-container rounded-lg transition-colors active:scale-95 cursor-pointer"
            >
              <Search className="w-5 h-5" />
            </button>
            <Link
              href={isGuest ? "/login" : "/account"}
              aria-label={isGuest ? "Sign in to account" : "My Account"}
              title={isGuest ? "Sign in" : "My Account"}
              className="w-12 h-12 items-center justify-center text-on-surface-variant hover:text-on-surface hover:bg-surface-container rounded-lg transition-colors active:scale-95 hidden sm:flex"
            >
              <User className="w-5 h-5" />
            </Link>
            <NotificationBell />
            <Link
              href="/account/wishlist"
              data-fly-target="wishlist-heart"
              aria-label={isGuest ? "Wishlist (sign in required)" : "Saved Wishlist"}
              title={isGuest ? "Sign in to view wishlist" : "Saved Wishlist"}
              className="w-12 h-12 items-center justify-center text-on-surface-variant hover:text-on-surface hover:bg-surface-container rounded-lg transition-colors active:scale-95 relative hidden sm:flex"
            >
              <m.span
                className="inline-flex items-center justify-center"
                animate={
                  wishlistPulse.active && !wishlistPulse.reducedMotion
                    ? { scale: [1, 1.25, 1] }
                    : { scale: 1 }
                }
                transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
              >
                <Heart className="w-5 h-5" />
              </m.span>
              {wishlistCount > 0 && (
                <m.span
                  animate={
                    wishlistPulse.active
                      ? wishlistPulse.reducedMotion
                        ? { opacity: [0.65, 1] }
                        : { scale: [1, 1.3, 1] }
                      : { scale: 1, opacity: 1 }
                  }
                  transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
                  className="absolute top-1.5 right-1.5 bg-secondary text-white min-w-4 h-4 px-1 rounded-full flex items-center justify-center font-sans text-[10px] font-bold tabular-nums"
                >
                  {wishlistCount > 99 ? "99+" : wishlistCount}
                </m.span>
              )}
            </Link>
            <Link
              href="/cart"
              data-fly-target="cart-bag"
              aria-label={isGuest ? "Shopping Bag (sign in required)" : "Shopping Bag"}
              title={isGuest ? "Sign in to view bag" : "Shopping Bag"}
              className="w-12 h-12 items-center justify-center text-on-surface hover:bg-surface-container rounded-lg transition-colors active:scale-95 relative flex"
            >
              <m.span
                className="inline-flex items-center justify-center"
                animate={
                  bagPulse.active && !bagPulse.reducedMotion
                    ? { scale: [1, 1.25, 1] }
                    : { scale: 1 }
                }
                transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
              >
                <ShoppingBag className="w-5 h-5" />
              </m.span>
              {cartCount > 0 && (
                <m.span
                  animate={
                    bagPulse.active
                      ? bagPulse.reducedMotion
                        ? { opacity: [0.65, 1] }
                        : { scale: [1, 1.3, 1] }
                      : { scale: 1, opacity: 1 }
                  }
                  transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
                  className="absolute top-1.5 right-1.5 bg-brand text-white min-w-4 h-4 px-1 rounded-full flex items-center justify-center font-sans text-[10px] font-bold tabular-nums"
                >
                  {cartCount > 99 ? "99+" : cartCount}
                </m.span>
              )}
            </Link>
          </div>
        </div>

        {/* Search Drawer */}
        <AnimatePresence>
          {isSearchOpen && (
            <m.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.22, ease: "easeOut" }}
              style={{ overflow: "hidden" }}
              className="bg-surface border-t border-outline-variant/30 py-5 px-margin-mobile md:px-margin-desktop"
            >
              <div className="max-w-2xl mx-auto space-y-3">
                <form
                  id="navbar-search-form"
                  name="navbarSearch"
                  onSubmit={handleSearchSubmit}
                  className="flex items-center gap-2"
                  toolname="quickSearch"
                  tooldescription="Quick search catalog for garments and styles"
                  data-toolname="quickSearch"
                  data-tooldescription="Quick search catalog for garments and styles"
                >
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-on-surface-variant" />
                    <input
                      id="navbar-search-input"
                      name="q"
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search Nehru jackets, coti, festive menswear..."
                      aria-label="Search garments and collections"
                      toolparamdescription="Garment style, color or category to search"
                      data-toolparamdescription="Garment style, color or category to search"
                      autoFocus
                      className="w-full bg-surface-container-lowest border border-outline-variant/60 rounded-lg py-2.5 pl-10 pr-4 font-body-sm text-sm outline-none focus:border-primary text-on-surface placeholder:text-on-surface-variant"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-6 py-2.5 bg-brand text-white font-sans text-xs uppercase tracking-wider font-bold rounded-lg hover:bg-brand-hover transition-colors"
                  >
                    Search
                  </button>
                </form>
                <div className="flex items-center gap-2 flex-wrap font-sans text-xs text-on-surface-variant pt-1">
                  <span>POPULAR:</span>
                  {Array.from(
                    new Set([
                      ...rootCategories.map((c) => c.name),
                      "Nehru Jacket",
                      "Sage Green",
                      "Sand Beige",
                    ])
                  )
                    .slice(0, 5)
                    .map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => {
                        router.push(`/shop?search=${encodeURIComponent(tag)}`);
                        setIsSearchOpen(false);
                      }}
                      className="px-2.5 py-1 bg-surface-container-high rounded-sm hover:text-brand transition-colors text-on-surface-variant"
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              </div>
            </m.div>
          )}
        </AnimatePresence>
      </header>

      {/* ─── Mobile Slide-in Drawer Menu ───────────────────────────────── */}
      <AnimatePresence>
        {isMobileDrawerOpen && (
          <div className="fixed inset-0 z-[100] flex lg:hidden">
            {/* Backdrop Overlay */}
            <m.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="fixed inset-0 bg-black/60 backdrop-blur-xs"
              onClick={() => setIsMobileDrawerOpen(false)}
              aria-hidden="true"
            />

            {/* Drawer Sheet */}
            <m.div
              role="dialog"
              aria-modal="true"
              aria-label="Navigation Menu"
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              className="relative z-[101] w-[88%] max-w-sm bg-on-surface text-white h-full shadow-2xl flex flex-col border-r border-on-secondary-fixed-variant/60"
            >
              {/* Drawer Header */}
              <div className="flex items-center justify-between px-6 py-5 border-b border-on-secondary-fixed-variant/60">
                <Link
                  href="/"
                  onClick={() => setIsMobileDrawerOpen(false)}
                  className="flex flex-col"
                >
                  <span className="font-headline-lg text-xl font-bold tracking-[-0.03em] text-white uppercase">
                    VIRASAT CLUB
                  </span>
                  <span className="font-sans text-xs tracking-[0.08em] text-secondary-fixed-dim uppercase">
                    MENSWEAR &amp; APPAREL
                  </span>
                </Link>
                <button
                  type="button"
                  onClick={() => setIsMobileDrawerOpen(false)}
                  aria-label="Close navigation menu"
                  className="w-10 h-10 -mr-2 text-secondary-fixed-dim hover:text-white rounded-lg active:scale-95 transition-colors flex items-center justify-center cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Drawer Navigation Links */}
              <nav className="flex-1 overflow-y-auto px-6 py-6 space-y-6">
                {/* Primary Curated Drops */}
                <div className="space-y-1">
                  <Link
                    href="/shop"
                    onClick={() => setIsMobileDrawerOpen(false)}
                    className="flex items-center justify-between py-3.5 border-b border-on-secondary-fixed-variant/60 text-white hover:text-surface-dim transition-colors group"
                  >
                    <span className="font-headline-sm text-lg sm:text-xl font-bold uppercase tracking-tight">
                      ALL DROPS
                    </span>
                    <ArrowRight className="w-4 h-4 text-secondary-fixed-dim group-hover:text-white group-hover:translate-x-0.5 transition-all" />
                  </Link>

                  {/* Dynamic Categories */}
                  {rootCategories.map((root) => {
                    const children = subcategoriesByParentId.get(root._id) || [];
                    const rootHref = getCategoryHref(root);
                    const isOpen = openMobileCategories.includes(root._id);

                    if (children.length === 0) {
                      return (
                        <Link
                          key={root._id}
                          href={rootHref}
                          onClick={() => setIsMobileDrawerOpen(false)}
                          className="flex items-center justify-between py-3.5 border-b border-on-secondary-fixed-variant/60 text-white hover:text-surface-dim transition-colors group"
                        >
                          <span className="font-headline-sm text-lg sm:text-xl font-bold uppercase tracking-tight">
                            {root.name}
                          </span>
                          <ArrowRight className="w-4 h-4 text-secondary-fixed-dim group-hover:text-white group-hover:translate-x-0.5 transition-all" />
                        </Link>
                      );
                    }

                    return (
                      <div key={root._id} className="border-b border-on-secondary-fixed-variant/60">
                        <button
                          type="button"
                          onClick={() => toggleMobileCategory(root._id)}
                          className="w-full flex items-center justify-between py-3.5 text-white hover:text-surface-dim transition-colors text-left cursor-pointer"
                        >
                          <span className="font-headline-sm text-lg sm:text-xl font-bold uppercase tracking-tight">
                            {root.name}
                          </span>
                          <ChevronDown
                            className={`w-4 h-4 text-secondary-fixed-dim transition-transform duration-200 ${
                              isOpen ? "rotate-180" : ""
                            }`}
                          />
                        </button>

                        <AnimatePresence initial={false}>
                          {isOpen && (
                            <m.div
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: "auto", opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ duration: 0.2, ease: "easeOut" }}
                              style={{ overflow: "hidden" }}
                              className="pb-3 pt-1 space-y-2 pl-3"
                            >
                              <Link
                                href={rootHref}
                                onClick={() => setIsMobileDrawerOpen(false)}
                                className="block font-sans text-xs uppercase font-bold text-surface-dim hover:text-white py-1"
                              >
                                All {root.name} &rarr;
                              </Link>
                              {children.map((sub) => (
                                <Link
                                  key={sub._id}
                                  href={getCategoryHref(sub)}
                                  onClick={() => setIsMobileDrawerOpen(false)}
                                  className="block text-sm text-secondary-fixed-dim hover:text-white transition-colors py-1 pl-2 border-l border-on-secondary-fixed-variant"
                                >
                                  {sub.name}
                                </Link>
                              ))}
                            </m.div>
                          )}
                        </AnimatePresence>
                      </div>
                    );
                  })}


                  <Link
                    href="/offers"
                    onClick={() => setIsMobileDrawerOpen(false)}
                    className="flex items-center justify-between py-3.5 border-b border-on-secondary-fixed-variant/60 text-white hover:text-surface-dim transition-colors group"
                  >
                    <span className="font-headline-sm text-lg sm:text-xl font-bold uppercase tracking-tight">
                      SPECIAL OFFERS
                    </span>
                    <span className="font-sans text-xs uppercase tracking-wider bg-white/10 text-white px-2 py-0.5 rounded font-bold">
                      DEALS
                    </span>
                  </Link>
                </div>

                {/* Secondary Customer Services */}
                <div className="pt-2 space-y-1">
                  <p className="font-sans text-xs text-secondary-fixed-dim/80 uppercase tracking-[0.08em] mb-2 font-bold">
                    CUSTOMER CARE
                  </p>
                  <Link
                    href="/account/orders"
                    onClick={() => setIsMobileDrawerOpen(false)}
                    className="flex items-center justify-between py-2 text-xs font-sans uppercase text-secondary-fixed-dim hover:text-white transition-colors"
                  >
                    <span>My Orders</span>
                    <ArrowRight className="w-3.5 h-3.5 text-secondary-fixed-dim/70" />
                  </Link>
                  <Link
                    href="/account/wishlist"
                    onClick={() => setIsMobileDrawerOpen(false)}
                    className="flex items-center justify-between py-2 text-xs font-sans uppercase text-secondary-fixed-dim hover:text-white transition-colors"
                  >
                    <span>Saved Wishlist</span>
                    {wishlistCount > 0 && (
                      <span className="font-sans text-xs text-white bg-secondary px-1.5 py-0.5 rounded-full font-bold">
                        {wishlistCount}
                      </span>
                    )}
                  </Link>
                  <Link
                    href="/support"
                    onClick={() => setIsMobileDrawerOpen(false)}
                    className="flex items-center justify-between py-2 text-xs font-sans uppercase text-secondary-fixed-dim hover:text-white transition-colors"
                  >
                    <span>Help &amp; Support</span>
                    <ArrowRight className="w-3.5 h-3.5 text-secondary-fixed-dim/70" />
                  </Link>
                </div>
              </nav>

              {/* Drawer Auth Footer */}
              <div className="p-5 border-t border-on-secondary-fixed-variant/60 bg-secondary/70 pb-safe">
                {!isGuest ? (
                  <div className="flex items-center justify-between">
                    <Link
                      href="/account"
                      onClick={() => setIsMobileDrawerOpen(false)}
                      className="flex items-center gap-2 text-xs font-sans uppercase font-bold text-white hover:text-surface-dim"
                    >
                      <User className="w-4 h-4 text-secondary-fixed-dim" />
                      <span>My Account</span>
                    </Link>
                    <Link
                      href="/account/orders"
                      onClick={() => setIsMobileDrawerOpen(false)}
                      className="text-xs font-sans uppercase text-secondary-fixed-dim hover:text-white font-bold"
                    >
                      Orders &rarr;
                    </Link>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3">
                    <Link
                      href="/login"
                      onClick={() => setIsMobileDrawerOpen(false)}
                      className="py-3 px-3 rounded-md bg-surface text-on-surface text-center font-sans text-xs font-bold uppercase hover:bg-surface-container transition-colors"
                    >
                      Sign In
                    </Link>
                    <Link
                      href="/register"
                      onClick={() => setIsMobileDrawerOpen(false)}
                      className="py-3 px-3 rounded-md border border-on-secondary-fixed-variant text-center font-sans text-xs font-bold uppercase text-white hover:bg-white/10 transition-colors"
                    >
                      Register
                    </Link>
                  </div>
                )}
              </div>
            </m.div>
          </div>
        )}
      </AnimatePresence>
      {!hideBottomNav && (
        <nav className="fixed bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] left-3 right-3 z-40 flex justify-around items-center px-2 py-1.5 rounded-full lg:hidden bg-surface/95 border border-outline-variant/40 backdrop-blur-lg shadow-[0_10px_28px_rgba(28,25,23,0.12)] gap-0.5 sm:gap-1 [transform:translate3d(0,0,0)] will-change-transform overflow-hidden">
          {pendingBottomNav && (
            <span
              aria-hidden="true"
              className="absolute top-0 left-0 right-0 h-0.5 bg-brand/20 overflow-hidden"
            >
              <span className="block h-full w-1/3 bg-brand animate-pulse rounded-full mx-auto" />
            </span>
          )}
          <Link
            href="/"
            onClick={() => {
              if (pathname !== "/") setPendingBottomNav("/");
            }}
            aria-busy={pendingBottomNav === "/"}
            className={`min-w-[56px] min-h-[48px] flex flex-col items-center justify-center p-1 rounded-lg active:scale-95 transition-all ${
              pendingBottomNav === "/" || (!pendingBottomNav && pathname === "/")
                ? "text-brand font-bold"
                : "text-on-surface-variant hover:text-on-surface"
            }`}
          >
            {pendingBottomNav === "/" ? <Loader2 className="w-5 h-5 animate-spin" /> : <Home className="w-5 h-5" />}
            <span className="font-sans text-xs uppercase mt-0.5">Home</span>
          </Link>

          <Link
            href="/shop"
            onClick={() => {
              if (pathname !== "/shop") setPendingBottomNav("/shop");
            }}
            aria-busy={pendingBottomNav === "/shop"}
            className={`min-w-[56px] min-h-[48px] flex flex-col items-center justify-center p-1 rounded-lg active:scale-95 transition-all ${
              pendingBottomNav === "/shop" ||
              (!pendingBottomNav && pathname === "/shop" && (!mounted || !window.location.search.includes("t-shirt")))
                ? "text-brand font-bold"
                : "text-on-surface-variant hover:text-on-surface"
            }`}
          >
            {pendingBottomNav === "/shop" ? <Loader2 className="w-5 h-5 animate-spin" /> : <ShoppingBag className="w-5 h-5" />}
            <span className="font-sans text-xs uppercase mt-0.5">Shop</span>
          </Link>

          <Link
            href="/offers"
            onClick={() => {
              if (!pathname.startsWith("/offers")) setPendingBottomNav("/offers");
            }}
            aria-busy={pendingBottomNav === "/offers"}
            className={`min-w-[56px] min-h-[48px] flex flex-col items-center justify-center p-1 rounded-lg active:scale-95 transition-all ${
              pendingBottomNav === "/offers" || (!pendingBottomNav && pathname.startsWith("/offers"))
                ? "text-brand font-bold"
                : "text-on-surface-variant hover:text-on-surface"
            }`}
          >
            {pendingBottomNav === "/offers" ? <Loader2 className="w-5 h-5 animate-spin" /> : <Sparkles className="w-5 h-5" />}
            <span className="font-sans text-xs uppercase mt-0.5">Offers</span>
          </Link>
          <Link
            href="/account/wishlist"
            data-fly-target="wishlist-heart"
            onClick={() => {
              if (pathname !== "/account/wishlist") setPendingBottomNav("/account/wishlist");
            }}
            aria-busy={pendingBottomNav === "/account/wishlist"}
            className={`min-w-[56px] min-h-[48px] flex flex-col items-center justify-center p-1 rounded-lg active:scale-95 transition-all relative ${
              pendingBottomNav === "/account/wishlist" || (!pendingBottomNav && pathname === "/account/wishlist")
                ? "text-brand font-bold"
                : "text-on-surface-variant hover:text-on-surface"
            }`}
          >
            <m.span
              className="inline-flex items-center justify-center"
              animate={
                wishlistPulse.active && !wishlistPulse.reducedMotion
                  ? { scale: [1, 1.25, 1] }
                  : { scale: 1 }
              }
              transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
            >
              {pendingBottomNav === "/account/wishlist" ? <Loader2 className="w-5 h-5 animate-spin" /> : <Heart className="w-5 h-5" />}
            </m.span>
            {wishlistCount > 0 && (
              <m.span
                animate={
                  wishlistPulse.active
                    ? wishlistPulse.reducedMotion
                      ? { opacity: [0.65, 1] }
                      : { scale: [1, 1.3, 1] }
                    : { scale: 1, opacity: 1 }
                }
                transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
                className="absolute top-1 right-3 bg-secondary text-white min-w-3.5 h-3.5 px-0.5 rounded-full flex items-center justify-center font-sans text-[10px] font-bold tabular-nums"
              >
                {wishlistCount > 99 ? "99+" : wishlistCount}
              </m.span>
            )}
            <span className="font-sans text-xs uppercase mt-0.5">Wishlist</span>
          </Link>

          <Link
            href={isGuest ? "/login" : "/account"}
            onClick={() => {
              const target = isGuest ? "/login" : "/account";
              if (pathname !== target) setPendingBottomNav("/account");
            }}
            aria-busy={pendingBottomNav === "/account"}
            className={`min-w-[56px] min-h-[48px] flex flex-col items-center justify-center p-1 rounded-lg active:scale-95 transition-all ${
              pendingBottomNav === "/account" ||
              (!pendingBottomNav && pathname.startsWith("/account") && pathname !== "/account/wishlist")
                ? "text-brand font-bold"
                : "text-on-surface-variant hover:text-on-surface"
            }`}
          >
            {pendingBottomNav === "/account" ? <Loader2 className="w-5 h-5 animate-spin" /> : <User className="w-5 h-5" />}
            <span className="font-sans text-xs uppercase mt-0.5">Account</span>
          </Link>
        </nav>
      )}
    </>
  );
}
