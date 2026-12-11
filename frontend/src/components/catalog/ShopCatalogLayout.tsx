"use client";

import { useState, useEffect, useRef, useCallback, useMemo, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import Image from "next/image";
import {
  SlidersHorizontal,
  X,
  ChevronDown,
  Check,
  ArrowUpDown,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  Loader2,
} from "lucide-react";
import { ProductCard, ProductCardProps } from "@/components/catalog/ProductCard";
import { CategoryItem, ThemeItem, getActiveCategories, getActiveThemes, filterStorefrontCategories } from "@/lib/catalog";
import { optimizeImageUrl } from "@/lib/imageUtils";
import {
  getCategoryImageStyle,
  getCategoryInitials,
  isConfiguredNextImageSrc,
  isValidCategoryImageUrl,
} from "@/lib/categoryCircle";

const ShopSidebarResizer = dynamic(
  () => import("@/components/catalog/ShopSidebarResizer").then((m) => m.ShopSidebarResizer),
  { ssr: false }
);

const ShopMobileFilterDrawer = dynamic(
  () => import("@/components/catalog/ShopMobileFilterDrawer").then((m) => m.ShopMobileFilterDrawer),
  { ssr: false }
);

const MIN_WIDTH = 220;
const MAX_WIDTH = 380;
const DEFAULT_WIDTH = 280;

const STORAGE_KEY_WIDTH = "threadvibe_shop_sidebar_width";
const STORAGE_KEY_COLLAPSED = "threadvibe_shop_sidebar_collapsed";

const SIZES = ["S", "M", "L", "XL", "2XL"];

const SORT_OPTIONS = [
  { value: "", label: "Featured" },
  { value: "-createdAt", label: "Newest First" },
  { value: "basePrice", label: "Price: Low to High" },
  { value: "-basePrice", label: "Price: High to Low" },
] as const;

interface ShopCatalogLayoutProps {
  products?: ProductCardProps[];
  total: number;
  currentSort: string;
  activeQuery: string;
  categories?: CategoryItem[];
  themes?: ThemeItem[];
  children?: React.ReactNode;
}

export function ShopCatalogLayout({
  products = [],
  total,
  currentSort,
  activeQuery,
  categories,
  themes,
  children,
}: ShopCatalogLayoutProps) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [isPending, startTransition] = useTransition();

  // Optimistic / local filter state for immediate UI responsiveness (0ms feedback)
  const [optimisticCategory, setOptimisticCategory] = useState<string | null>(searchParams.get("category"));
  const [optimisticTheme, setOptimisticTheme] = useState<string | null>(searchParams.get("theme"));
  const [optimisticSize, setOptimisticSize] = useState<string | null>(searchParams.get("size"));
  const [optimisticMaxPrice, setOptimisticMaxPrice] = useState<string | null>(searchParams.get("maxPrice"));
  const [optimisticSort, setOptimisticSort] = useState<string | null>(searchParams.get("sort"));
  const [pendingAction, setPendingAction] = useState<{ key: string; value?: string | null } | null>(null);

  // Keep a ref to latest parameters so rapid clicks during in-flight transitions do not drop filters
  const latestParamsRef = useRef<URLSearchParams>(new URLSearchParams(searchParams.toString()));

  // Synchronize optimistic filters with searchParams whenever committed by Next.js router
  useEffect(() => {
    setOptimisticCategory(searchParams.get("category"));
    setOptimisticTheme(searchParams.get("theme"));
    setOptimisticSize(searchParams.get("size"));
    setOptimisticMaxPrice(searchParams.get("maxPrice"));
    setOptimisticSort(searchParams.get("sort"));
    setPendingAction(null);
    latestParamsRef.current = new URLSearchParams(searchParams.toString());
  }, [searchParams]);

  // Desktop sidebar resizable & collapsible state
  const [sidebarWidth, setSidebarWidth] = useState<number>(DEFAULT_WIDTH);
  const [isCollapsed, setIsCollapsed] = useState<boolean>(false);
  const [isDesktop, setIsDesktop] = useState<boolean>(false);

  // Mobile / Tablet drawer state (<1024px)
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState<boolean>(false);

  // Custom Sort dropdown state & outside-click/Escape dismissal
  const [sortOpen, setSortOpen] = useState<boolean>(false);
  const sortMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!sortOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (sortMenuRef.current && !sortMenuRef.current.contains(e.target as Node)) {
        setSortOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSortOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [sortOpen]);

  // Price slider / number input local state
  const currentMaxPrice = searchParams.get("maxPrice") || "";
  const [priceInput, setPriceInput] = useState<string>(currentMaxPrice);

  const [fetchedCategories, setFetchedCategories] = useState<CategoryItem[] | null>(null);
  const [fetchedThemes, setFetchedThemes] = useState<ThemeItem[] | null>(null);
  const [loadingFilters, setLoadingFilters] = useState<boolean>(!categories || !themes);
  const [failedCategoryImages, setFailedCategoryImages] = useState<Record<string, boolean>>({});

  const categoryList = useMemo(
    () => filterStorefrontCategories(categories ?? fetchedCategories ?? []),
    [categories, fetchedCategories]
  );
  const themeList = useMemo(
    () => themes ?? fetchedThemes ?? [],
    [themes, fetchedThemes]
  );

  useEffect(() => {
    if (categories && themes) {
      return;
    }

    let isMounted = true;
    setLoadingFilters(true);
    Promise.all([getActiveCategories(), getActiveThemes()])
      .then(([cats, thms]) => {
        if (!isMounted) return;
        setFetchedCategories(cats);
        setFetchedThemes(thms);
        setLoadingFilters(false);
      })
      .catch((err: unknown) => {
        if (!isMounted) return;
        console.error("Failed to fetch filter options", err);
        setLoadingFilters(false);
      });

    return () => {
      isMounted = false;
    };
  }, [categories, themes]);

  const { rootCategories, childrenByParentId } = useMemo(() => {
    const roots: CategoryItem[] = [];
    const childrenMap = new Map<string, CategoryItem[]>();

    for (const cat of categoryList) {
      if (cat.parentCategory) {
        const parentId = typeof cat.parentCategory === "object" ? cat.parentCategory._id : cat.parentCategory;
        const existing = childrenMap.get(parentId) || [];
        existing.push(cat);
        childrenMap.set(parentId, existing);
      } else {
        roots.push(cat);
      }
    }

    roots.sort((a, b) => a.displayOrder - b.displayOrder);
    childrenMap.forEach((list) => list.sort((a, b) => a.displayOrder - b.displayOrder));

    return { rootCategories: roots, childrenByParentId: childrenMap };
  }, [categoryList]);

  const containerRef = useRef<HTMLDivElement>(null);
  // Synchronize price input when URL params change
  useEffect(() => {
    setPriceInput(searchParams.get("maxPrice") || "");
  }, [searchParams]);

  // Read saved user preferences from localStorage on mount
  useEffect(() => {
    try {
      setIsDesktop(window.innerWidth >= 1024);
      const savedWidth = localStorage.getItem(STORAGE_KEY_WIDTH);
      if (savedWidth) {
        const parsed = Number(savedWidth);
        if (Number.isFinite(parsed) && parsed >= MIN_WIDTH && parsed <= MAX_WIDTH) {
          setSidebarWidth(parsed);
        }
      }

      const savedCollapsed = localStorage.getItem(STORAGE_KEY_COLLAPSED);
      if (savedCollapsed !== null) {
        setIsCollapsed(savedCollapsed === "true");
      }
    } catch {
      // Ignore localStorage failure in restricted contexts
    }
  }, []);

  // Compute active filters count
  // Compute active filters count using optimistic state for immediate badge updates
  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (optimisticCategory) count++;
    if (optimisticTheme) count++;
    if (optimisticSize) count++;
    if (optimisticMaxPrice && optimisticMaxPrice.trim() !== "") count++;
    return count;
  }, [optimisticCategory, optimisticTheme, optimisticSize, optimisticMaxPrice]);

  // Generic filter update helper with optimistic feedback & transition
  const updateFilter = useCallback(
    (key: string, value: string | null) => {
      if (key === "category") setOptimisticCategory(value);
      if (key === "theme") setOptimisticTheme(value);
      if (key === "size") setOptimisticSize(value);
      if (key === "maxPrice") setOptimisticMaxPrice(value);
      if (key === "sort") setOptimisticSort(value);
      setPendingAction({ key, value });

      const nextParams = new URLSearchParams(latestParamsRef.current.toString());
      if (value) {
        nextParams.set(key, value);
      } else {
        nextParams.delete(key);
      }
      nextParams.delete("page");
      latestParamsRef.current = nextParams;

      startTransition(() => {
        const queryStr = nextParams.toString();
        router.push(queryStr ? `/shop?${queryStr}` : "/shop");
      });
    },
    [router]
  );

  // Reset all facet filters with optimistic feedback & transition
  const handleClearAll = useCallback(() => {
    setOptimisticCategory(null);
    setOptimisticTheme(null);
    setOptimisticSize(null);
    setOptimisticMaxPrice(null);
    setPriceInput("");
    setPendingAction({ key: "all" });

    const nextParams = new URLSearchParams(latestParamsRef.current.toString());
    nextParams.delete("category");
    nextParams.delete("theme");
    nextParams.delete("size");
    nextParams.delete("maxPrice");
    nextParams.delete("search");
    nextParams.delete("q");
    nextParams.delete("page");
    latestParamsRef.current = nextParams;

    startTransition(() => {
      const queryStr = nextParams.toString();
      router.push(queryStr ? `/shop?${queryStr}` : "/shop");
    });
  }, [router]);

  // Desktop sidebar toggle with persistence
  const handleToggleSidebar = useCallback(() => {
    setIsCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_KEY_COLLAPSED, next.toString());
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const handleClearSearch = () => {
    setPendingAction({ key: "search", value: "" });
    const nextParams = new URLSearchParams(latestParamsRef.current.toString());
    nextParams.delete("search");
    nextParams.delete("q");
    nextParams.delete("page");
    latestParamsRef.current = nextParams;

    startTransition(() => {
      const queryStr = nextParams.toString();
      router.push(queryStr ? `/shop?${queryStr}` : "/shop");
    });
  };

  const handleSortChange = (val: string) => {
    setSortOpen(false);
    setOptimisticSort(val || null);
    setPendingAction({ key: "sort", value: val });

    const nextParams = new URLSearchParams(latestParamsRef.current.toString());
    if (val) {
      nextParams.set("sort", val);
    } else {
      nextParams.delete("sort");
    }
    nextParams.delete("page");
    latestParamsRef.current = nextParams;

    startTransition(() => {
      const queryStr = nextParams.toString();
      router.push(queryStr ? `/shop?${queryStr}` : "/shop");
    });
  };

  const handlePriceCommit = (valStr: string) => {
    const trimmed = valStr.trim();
    if (!trimmed) {
      updateFilter("maxPrice", null);
      return;
    }
    const num = Number(trimmed);
    if (Number.isFinite(num) && num > 0) {
      updateFilter("maxPrice", Math.round(num).toString());
    }
  };

  // Shared Filter Groups Markup
  const renderFilterContent = () => (
    <div className="space-y-6">
      {/* Category Filter */}
      <div className="border-b border-outline-variant/15 pb-5">
        <h3 className="font-sans text-xs uppercase text-on-surface font-bold tracking-wider mb-3.5 flex justify-between items-center">
          <span>Category</span>
          <Minus className="w-3.5 h-3.5 text-on-surface-variant" />
        </h3>
        {loadingFilters ? (
          <div className="space-y-2">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-4 bg-surface-container animate-pulse rounded w-3/4" />
            ))}
          </div>
        ) : categoryList.length === 0 ? (
          <p className="text-xs text-on-surface-variant italic">No categories available</p>
        ) : (
          <div className="space-y-2.5 font-body-sm text-xs text-on-surface-variant">
            {rootCategories.map((root) => {
              const isSelected = (optimisticCategory || "").toLowerCase() === root.slug.toLowerCase();
              const isPendingThis = isPending && pendingAction?.key === "category" && pendingAction?.value === root.slug;
              const children = childrenByParentId.get(root._id) || [];
              return (
                <div key={root._id} className="space-y-1.5">
                  <label className="flex items-center gap-3 cursor-pointer group select-none">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={(e) => updateFilter("category", e.target.checked ? root.slug : null)}
                      className="form-checkbox text-primary border-outline-variant/60 rounded focus:ring-primary h-4 w-4 transition-all accent-primary cursor-pointer"
                    />
                    <span className={`group-hover:text-primary transition-colors ${isSelected ? "font-bold text-on-surface" : ""}`}>
                      {root.name}
                    </span>
                    {isPendingThis && (
                      <Loader2 className="w-3 h-3 animate-spin text-primary ml-auto" />
                    )}
                    {!isPendingThis && typeof root.productCount === "number" && root.productCount > 0 && (
                      <span className="font-sans text-xs text-on-surface-variant ml-auto">
                        ({root.productCount})
                      </span>
                    )}
                  </label>
                  {children.length > 0 && (
                    <div className="pl-6 space-y-1.5 border-l border-outline-variant/20 ml-2">
                      {children.map((child) => {
                        const isChildSelected = (optimisticCategory || "").toLowerCase() === child.slug.toLowerCase();
                        const isChildPendingThis = isPending && pendingAction?.key === "category" && pendingAction?.value === child.slug;
                        return (
                          <label key={child._id} className="flex items-center gap-2.5 cursor-pointer group select-none">
                            <input
                              type="checkbox"
                              checked={isChildSelected}
                              onChange={(e) => updateFilter("category", e.target.checked ? child.slug : null)}
                              className="form-checkbox text-primary border-outline-variant/60 rounded focus:ring-primary h-3.5 w-3.5 transition-all accent-primary cursor-pointer"
                            />
                            <span className={`group-hover:text-primary transition-colors text-[11px] ${isChildSelected ? "font-bold text-on-surface" : ""}`}>
                              {child.name}
                            </span>
                            {isChildPendingThis && (
                              <Loader2 className="w-2.5 h-2.5 animate-spin text-primary ml-auto" />
                            )}
                            {!isChildPendingThis && typeof child.productCount === "number" && child.productCount > 0 && (
                              <span className="font-sans text-xs text-on-surface-variant ml-auto">
                                ({child.productCount})
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Capsule Theme Filter — only shown when active themes exist */}
      {(loadingFilters || themeList.length > 0) && (
        <div className="border-b border-outline-variant/15 pb-5">
          <h3 className="font-sans text-xs uppercase text-on-surface font-bold tracking-wider mb-3.5 flex justify-between items-center">
            <span>Capsule Drops</span>
            <Minus className="w-3.5 h-3.5 text-on-surface-variant" />
          </h3>
          {loadingFilters ? (
            <div className="space-y-2">
              {[1, 2].map((i) => (
                <div key={i} className="h-4 bg-surface-container animate-pulse rounded w-2/3" />
              ))}
            </div>
          ) : (
            <div className="space-y-2 font-body-sm text-xs text-on-surface-variant">
              {themeList.map((theme) => {
                const isSelected = (optimisticTheme || "").toLowerCase() === theme.slug.toLowerCase();
                const isThemePendingThis = isPending && pendingAction?.key === "theme" && pendingAction?.value === theme.slug;
                return (
                  <label key={theme._id} className="flex items-center gap-3 cursor-pointer group select-none">
                    <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={(e) => updateFilter("theme", e.target.checked ? theme.slug : null)}
                    className="form-checkbox text-primary border-outline-variant/60 rounded focus:ring-primary h-4 w-4 transition-all accent-primary cursor-pointer"
                  />
                  <span className={`group-hover:text-primary transition-colors ${isSelected ? "font-bold text-on-surface" : ""}`}>
                    {theme.name}
                  </span>
                  {isThemePendingThis && (
                    <Loader2 className="w-3 h-3 animate-spin text-primary ml-auto" />
                  )}
                  {!isThemePendingThis && typeof theme.productCount === "number" && theme.productCount > 0 && (
                    <span className="font-sans text-xs text-on-surface-variant ml-auto">
                      ({theme.productCount})
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        )}
        </div>
      )}

      {/* Max Price Filter */}
      <div className="border-b border-outline-variant/15 pb-5">
        <h3 className="font-sans text-xs uppercase text-on-surface font-bold tracking-wider mb-3.5 flex justify-between items-center">
          <span>Max Price</span>
          <Minus className="w-3.5 h-3.5 text-on-surface-variant" />
        </h3>
        <div className="space-y-2">
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant font-sans text-xs font-bold">
              ₹
            </span>
            <input
              type="number"
              min="0"
              max="15000"
              value={priceInput}
              onChange={(e) => setPriceInput(e.target.value)}
              onBlur={(e) => handlePriceCommit(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.currentTarget.blur();
                }
              }}
              placeholder="e.g. 2499"
              aria-label="Filter by maximum price"
              className="w-full bg-surface-container-low text-on-surface placeholder:text-on-surface-variant border border-outline-variant/40 rounded-lg pl-7 pr-3 py-2 text-xs font-sans focus:border-primary focus:outline-none"
            />
          </div>
          {optimisticMaxPrice && (
            <button
              type="button"
              onClick={() => {
                setPriceInput("");
                updateFilter("maxPrice", null);
              }}
              className="font-sans text-xs text-primary hover:underline flex items-center gap-1 pt-0.5 active:scale-95 cursor-pointer"
            >
              Reset price cap
            </button>
          )}
        </div>
      </div>

      {/* Size Filter */}
      <div className="pb-2">
        <h3 className="font-sans text-xs uppercase text-on-surface font-bold tracking-wider mb-3.5 flex justify-between items-center">
          <span>Garment Size</span>
          <Minus className="w-3.5 h-3.5 text-on-surface-variant" />
        </h3>
        <div className="flex flex-wrap gap-2">
          {SIZES.map((size) => {
            const isSelected = optimisticSize === size;
            const isSizePendingThis = isPending && pendingAction?.key === "size" && pendingAction?.value === size;
            return (
              <button
                key={size}
                type="button"
                onClick={() => updateFilter("size", isSelected ? null : size)}
                className={`relative w-10 h-10 flex items-center justify-center border rounded-md font-sans text-xs transition-all active:scale-95 cursor-pointer ${
                  isSelected
                    ? "border-on-surface bg-on-surface text-white font-bold shadow-xs"
                    : "border-outline-variant/50 text-on-surface hover:border-on-surface bg-surface-container-lowest"
                }`}
              >
                <span>{size}</span>
                {isSizePendingThis && (
                  <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-primary animate-ping" />
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );

  const pageHeading = activeQuery
    ? `Results for "${activeQuery}"`
    : optimisticCategory
      ? categoryList.find((c) => c.slug.toLowerCase() === optimisticCategory.toLowerCase())?.name ||
        "Tailored Menswear"
      : optimisticTheme
        ? themeList.find((t) => t.slug.toLowerCase() === optimisticTheme.toLowerCase())?.name ||
          "Tailored Menswear"
        : "Tailored Menswear";

  return (
    <div className="space-y-3 sm:space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1 pt-1">
        <h1 className="font-headline-lg text-2xl sm:text-3xl font-bold text-on-surface tracking-[-0.02em] leading-tight">
          {pageHeading}
        </h1>
      </div>

      {/* ─── MENSWEAR COLLECTION SHORTCUTS ──────────────────────────── */}
      <nav
        aria-label="Quick Category Filter"
        className="flex items-start justify-start lg:justify-center gap-3 sm:gap-4 lg:gap-5 overflow-x-auto hide-scrollbar py-1.5 sm:py-2 -mx-4 px-4 sm:mx-0 sm:px-0"
      >
        {(() => {
          const isAllSelected = !optimisticCategory;
          const isAllPending = isPending && pendingAction?.key === "category" && !pendingAction?.value;
          return (
            <button
              type="button"
              aria-pressed={isAllSelected}
              onClick={() => updateFilter("category", null)}
              className="group shrink-0 w-16 sm:w-20 flex flex-col items-center gap-1.5 cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-on-surface focus-visible:ring-offset-2"
            >
              <span
                className={`relative w-16 h-16 sm:w-20 sm:h-20 rounded-full overflow-hidden flex items-center justify-center bg-on-surface text-white transition-[transform,box-shadow,border-color] duration-150 ease-out group-active:scale-[0.97] ${
                  isAllSelected
                    ? "ring-2 ring-on-surface ring-offset-2 ring-offset-background border border-on-surface"
                    : "border border-outline-variant/60 group-hover:border-on-surface"
                }`}
              >
                <span className="font-sans text-xs sm:text-sm font-bold tracking-wider uppercase select-none">
                  ALL
                </span>
                {isAllPending && (
                  <span className="absolute inset-0 bg-on-surface/50 flex items-center justify-center">
                    <Loader2 className="w-4 h-4 animate-spin text-white" />
                  </span>
                )}
              </span>
              <span
                className={`w-full text-center font-sans text-xs uppercase tracking-wider leading-tight line-clamp-2 break-words transition-colors duration-150 ${
                  isAllSelected
                    ? "font-bold text-on-surface"
                    : "font-medium text-on-surface-variant group-hover:text-on-surface"
                }`}
              >
                ALL DROPS
              </span>
            </button>
          );
        })()}
        {categoryList.map((cat) => {
          const isSelected = (optimisticCategory || "").toLowerCase() === cat.slug.toLowerCase();
          const isPendingThis = isPending && pendingAction?.key === "category" && pendingAction?.value === cat.slug;
          const imageKey = `${cat._id}:${cat.image || ""}`;
          const hasValidImage = isValidCategoryImageUrl(cat.image) && !failedCategoryImages[imageKey];
          const optimizedSrc = hasValidImage ? optimizeImageUrl(cat.image, 200) : "";
          const imageStyle = getCategoryImageStyle(cat.imageFocusX, cat.imageFocusY, cat.imageZoom);
          const initials = getCategoryInitials(cat.name);

          return (
            <button
              key={cat._id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => updateFilter("category", isSelected ? null : cat.slug)}
              className="group shrink-0 w-16 sm:w-20 flex flex-col items-center gap-1.5 cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-on-surface focus-visible:ring-offset-2"
            >
              <span
                className={`relative w-16 h-16 sm:w-20 sm:h-20 rounded-full overflow-hidden flex items-center justify-center transition-[transform,box-shadow,border-color] duration-150 ease-out group-active:scale-[0.97] ${
                  hasValidImage ? "bg-surface-container-lowest" : "bg-surface-container-high"
                } ${
                  isSelected
                    ? "ring-2 ring-on-surface ring-offset-2 ring-offset-background border border-on-surface"
                    : "border border-outline-variant/60 group-hover:border-on-surface"
                }`}
              >
                {hasValidImage ? (
                  <Image
                    src={optimizedSrc}
                    alt={cat.name}
                    fill
                    sizes="(min-width: 640px) 80px, 64px"
                    unoptimized={!isConfiguredNextImageSrc(optimizedSrc)}
                    style={imageStyle}
                    onError={() =>
                      setFailedCategoryImages((prev) =>
                        prev[imageKey] ? prev : { ...prev, [imageKey]: true }
                      )
                    }
                  />
                ) : (
                  <span className="font-sans text-sm sm:text-base lg:text-lg font-bold uppercase text-on-surface-variant select-none">
                    {initials}
                  </span>
                )}
                {isPendingThis && (
                  <span className="absolute inset-0 bg-on-surface/45 flex items-center justify-center">
                    <Loader2 className="w-4 h-4 animate-spin text-white" />
                  </span>
                )}
              </span>
              <span
                className={`w-full text-center font-sans text-xs uppercase tracking-wider leading-tight line-clamp-2 break-words transition-colors duration-150 ${
                  isSelected
                    ? "font-bold text-on-surface"
                    : "font-medium text-on-surface-variant group-hover:text-on-surface"
                }`}
              >
                {cat.name}
              </span>
            </button>
          );
        })}
      </nav>

      {/* ─── TOP SHIMMER PROGRESS BAR (CSS transition/animation) ──────── */}
      {isPending && (
        <div
          role="progressbar"
          aria-label="Updating catalog drops"
          className="w-full bg-primary/15 rounded-full overflow-hidden relative h-[3px] transition-opacity duration-150 animate-pulse"
        >
          <div className="absolute top-0 bottom-0 bg-primary rounded-full w-2/5 animate-[pulse_1s_ease-in-out_infinite]" />
        </div>
      )}

      {/* ─── INTEGRATED TOOLBAR ────────────────────────────────────────── */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between bg-surface-container-lowest px-3.5 py-2.5 sm:px-4 sm:py-2.5 rounded-xl border border-outline-variant/25 shadow-xs gap-3">
          {/* Desktop Left: Filters Sidebar Toggle (Mobile uses floating FAB) */}
          <button
            type="button"
            onClick={handleToggleSidebar}
            aria-label={isCollapsed ? "Expand filter sidebar" : "Collapse filter sidebar"}
            aria-expanded={!isCollapsed}
            aria-controls="shop-filter-sidebar"
            className={`hidden lg:flex items-center gap-2 px-3.5 py-2 min-h-[42px] rounded-lg font-sans text-xs font-bold transition-[transform,background-color,border-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] border shrink-0 active:scale-[0.97] cursor-pointer ${
              !isCollapsed || activeFiltersCount > 0
                ? "bg-on-surface text-white border-on-surface shadow-xs"
                : "bg-surface-container-low text-on-surface border-outline-variant hover:border-on-surface hover:bg-surface-container"
            }`}
          >
            {isCollapsed ? (
              <PanelLeftOpen className="w-4 h-4 text-inherit" />
            ) : (
              <PanelLeftClose className="w-4 h-4 text-inherit" />
            )}
            <span>Filters</span>
            {isPending ? (
              <span className="flex items-center justify-center min-w-4 h-4 px-1 rounded-full bg-brand text-white text-xs font-sans font-bold leading-none">
                <Loader2 className="w-2.5 h-2.5 animate-spin" />
              </span>
            ) : activeFiltersCount > 0 ? (
              <span className="flex items-center justify-center min-w-4 h-4 px-1 rounded-full bg-brand text-white text-xs font-sans font-bold tabular-nums leading-none">
                {activeFiltersCount}
              </span>
            ) : null}
          </button>

          {/* Results Count + Sort Dropdown */}
          <div className="flex items-center gap-2.5 sm:gap-4 justify-between lg:justify-end w-full lg:w-auto min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0 flex-1 lg:flex-initial">
              <span className="font-body-sm text-xs text-on-surface-variant leading-snug sm:whitespace-nowrap tabular-nums">
                {`Showing ${total} ${total === 1 ? "product" : "products"}${products.length > total ? ` (${products.length} colourways)` : ""}`}
              </span>
              {isPending && (
                <span className="inline-flex items-center gap-1 font-sans text-xs text-primary bg-primary/10 border border-primary/20 px-2 py-0.5 rounded-full font-bold shrink-0">
                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                  <span>Updating...</span>
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0" ref={sortMenuRef}>
              <span className="font-sans text-xs text-on-surface-variant uppercase hidden sm:inline">Sort:</span>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setSortOpen((prev) => !prev)}
                  aria-haspopup="listbox"
                  aria-expanded={sortOpen}
                  aria-label="Sort products by"
                  className="flex items-center gap-2 bg-surface-container-lowest border border-outline-variant/50 hover:border-on-surface/40 rounded-lg px-3 py-2 min-h-[42px] sm:min-h-[44px] text-xs font-sans font-semibold text-on-surface transition-[border-color,background-color,transform] duration-150 ease-out active:scale-[0.97] cursor-pointer shadow-2xs"
                >
                  <ArrowUpDown className="w-3.5 h-3.5 text-on-surface-variant shrink-0" />
                  <span className="truncate max-w-[125px] sm:max-w-none">
                    {SORT_OPTIONS.find((opt) => opt.value === (optimisticSort ?? currentSort))?.label || "Featured"}
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-on-surface-variant shrink-0 transition-transform duration-150 ease-out ${
                      sortOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>

                {sortOpen && (
                  <div
                    role="listbox"
                    aria-label="Sort products"
                    style={{ transformOrigin: "top right" }}
                    className="absolute right-0 top-full mt-1.5 w-52 bg-surface-container-lowest border border-outline-variant/30 rounded-xl shadow-[0_12px_36px_rgba(15,23,42,0.12)] z-30 p-1.5 transition-[opacity,transform] duration-150 ease-out"
                  >
                    {SORT_OPTIONS.map((option) => {
                      const activeSort = optimisticSort ?? currentSort;
                      const isSelected = activeSort === option.value;
                      return (
                        <button
                          key={option.value || "featured"}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => handleSortChange(option.value)}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-xs font-sans transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.98] cursor-pointer text-left ${
                            isSelected
                              ? "bg-on-surface text-white font-bold"
                              : "text-on-surface hover:bg-surface-container font-medium"
                          }`}
                        >
                          <span>{option.label}</span>
                          {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Active Filters Summary Strip */}
        {(activeFiltersCount > 0 || activeQuery) && (
          <div className="flex flex-wrap items-center gap-2 text-xs py-1">
            <div className="flex items-center gap-1.5 font-sans text-xs text-on-surface-variant uppercase font-bold">
              {isPending && <Loader2 className="w-3 h-3 text-primary animate-spin" />}
              <span>Active:</span>
            </div>
            {optimisticCategory && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface-container-high text-on-surface font-sans text-xs border border-outline-variant/30">
                <span>
                  Category: {categoryList.find(c => c.slug.toLowerCase() === (optimisticCategory || "").toLowerCase())?.name || optimisticCategory}
                </span>
                <button
                  type="button"
                  onClick={() => updateFilter("category", null)}
                  className="hover:text-primary p-0.5 rounded transition-colors active:scale-90 cursor-pointer"
                  aria-label="Remove category filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {optimisticTheme && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface-container-high text-on-surface font-sans text-xs border border-outline-variant/30">
                <span>
                  Drop: {themeList.find(t => t.slug.toLowerCase() === (optimisticTheme || "").toLowerCase())?.name || optimisticTheme}
                </span>
                <button
                  type="button"
                  onClick={() => updateFilter("theme", null)}
                  className="hover:text-primary p-0.5 rounded transition-colors active:scale-90 cursor-pointer"
                  aria-label="Remove drop theme filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {optimisticSize && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface-container-high text-on-surface font-sans text-xs border border-outline-variant/30">
                <span>Size: {optimisticSize}</span>
                <button
                  type="button"
                  onClick={() => updateFilter("size", null)}
                  className="hover:text-primary p-0.5 rounded transition-colors active:scale-90 cursor-pointer"
                  aria-label="Remove size filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {optimisticMaxPrice && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface-container-high text-on-surface font-sans text-xs border border-outline-variant/30">
                <span>Max: ₹{optimisticMaxPrice}</span>
                <button
                  type="button"
                  onClick={() => updateFilter("maxPrice", null)}
                  className="hover:text-primary p-0.5 rounded transition-colors active:scale-90 cursor-pointer"
                  aria-label="Remove price filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {activeQuery && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-primary/10 text-primary border border-primary/20 font-sans text-xs">
                <span>Query: &quot;{activeQuery}&quot;</span>
                <button
                  type="button"
                  onClick={handleClearSearch}
                  className="hover:text-on-surface p-0.5 rounded transition-colors active:scale-90 cursor-pointer"
                  aria-label="Clear search query"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}

            <button
              type="button"
              onClick={handleClearAll}
              className="inline-flex items-center gap-1 font-sans text-xs text-primary hover:underline font-bold ml-1 active:scale-95 cursor-pointer"
            >
              <RotateCcw className={`w-3 h-3 ${isPending && pendingAction?.key === "all" ? "animate-spin" : ""}`} /> Clear All
            </button>
          </div>
        )}
      </div>

      {/* ─── MAIN CATALOG WORKSPACE ────────────────────────────────────── */}
      <div ref={containerRef} className="flex items-start w-full relative">
        {/* Desktop Sidebar (Rendered on ≥1024px; Collapsible & Resizable) */}
        <aside
          id="shop-filter-sidebar"
          style={{
            width: isCollapsed ? 0 : `${sidebarWidth}px`,
          }}
          className={`hidden lg:block shrink-0 transition-[width,opacity] duration-300 ease-out ${
            isCollapsed
              ? "w-0 opacity-0 pointer-events-none invisible overflow-hidden m-0 p-0"
              : "opacity-100 visible"
          }`}
        >
          <div
            style={{ width: `${sidebarWidth}px` }}
            className="p-6 bg-surface-container-lowest rounded-xl border border-outline-variant/20 shadow-xs space-y-6"
          >
            <div className="flex justify-between items-center border-b border-outline-variant/15 pb-3.5">
              <div className="flex items-center gap-2">
                <h2 className="font-headline-sm text-sm font-bold text-on-surface uppercase tracking-wider">
                  Filter Drops
                </h2>
                {isPending && (
                  <Loader2 className="w-3 h-3 text-primary animate-spin" />
                )}
              </div>
              {activeFiltersCount > 0 && (
                <button
                  type="button"
                  onClick={handleClearAll}
                  className="font-sans text-xs text-primary hover:underline font-bold active:scale-95 cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>

            {renderFilterContent()}
          </div>
        </aside>

        {/* Draggable Vertical Divider (Only active on desktop when expanded) */}
        {!isCollapsed && isDesktop && (
          <ShopSidebarResizer
            sidebarWidth={sidebarWidth}
            onWidthChange={setSidebarWidth}
            containerRef={containerRef}
          />
        )}

        {/* Product Grid Area (Expands into available horizontal space) */}
        <div
          className="flex-1 min-w-0 transition-all duration-300 relative"
          aria-busy={isPending}
        >
          {/* Floating Pending Indicator */}
          {isPending && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 z-30 pointer-events-none transition-all duration-150">
              <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-on-surface/95 text-white shadow-xl border border-on-secondary-fixed-variant/60 backdrop-blur-md font-sans text-xs font-bold tracking-wider uppercase">
                <Loader2 className="w-3.5 h-3.5 text-primary animate-spin" />
                <span>Updating drops...</span>
              </div>
            </div>
          )}

          <div
            data-collapsed={isCollapsed ? "true" : "false"}
            className={`group/catalog transition-opacity duration-200 ${
              isPending ? "opacity-35 pointer-events-none select-none" : "opacity-100"
            }`}
          >
            {children ? (
              children
            ) : products.length > 0 ? (
              <div
                className={`grid gap-3 sm:gap-4 md:gap-6 ${
                  isCollapsed
                    ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4"
                    : "grid-cols-2 lg:grid-cols-3"
                }`}
              >
                {products.map((product, idx) => (
                  <ProductCard
                    key={product.cardKey || (product.selectedColor ? `${product._id}-${product.selectedColor}` : product._id)}
                    priority={idx < 3}
                    fetchPriority={idx === 0 ? "high" : "auto"}
                    belowFold={idx >= 4}
                    {...product}
                  />
                ))}
              </div>
            ) : (
              <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/30 p-12 text-center space-y-4 my-4">
                <p className="font-sans text-xs uppercase tracking-[0.08em] text-primary font-bold">
                  {optimisticCategory ? "COLLECTION COMING SOON" : "NO MATCHING PRODUCTS FOUND"}
                </p>
                <h3 className="font-headline-sm text-xl font-bold text-on-surface">
                  {optimisticCategory
                    ? "No products in this collection yet"
                    : "We couldn't find any products matching your filters."}
                </h3>
                <p className="text-xs text-on-surface-variant max-w-md mx-auto">
                  {optimisticCategory
                    ? "We are curating new tailored pieces for this collection. Explore our Nehru jackets and core menswear essentials below."
                    : "Try broadening your criteria, increasing max price, or reset filters to browse our full collection."}
                </p>
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={handleClearAll}
                    className="inline-flex items-center justify-center gap-2 px-6 py-2.5 bg-on-surface text-white font-sans text-xs uppercase tracking-wider rounded-md font-bold hover:bg-secondary active:scale-95 transition-all cursor-pointer shadow-sm"
                  >
                    {isPending && pendingAction?.key === "all" ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>RESETTING...</span>
                      </>
                    ) : (
                      <span>Browse all products</span>
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* Pagination / Progress Indicator */}
            {!children && products.length > 0 && products.length < total && (
              <div className="mt-16 flex flex-col items-center justify-center border-t border-outline-variant/20 pt-8">
                <p className="font-sans text-xs text-on-surface-variant mb-3 uppercase tracking-wider">
                  VIEWING {products.length} OF {total} PRODUCTS
                </p>
                <div className="w-48 h-1 bg-surface-container-high rounded-full overflow-hidden">
                  <div
                    className="h-full bg-primary transition-all duration-300"
                    style={{ width: `${(products.length / total) * 100}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ─── MOBILE & TABLET FLOATING FILTER FAB (<1024px) ─────────────── */}
      <button
        type="button"
        onClick={() => setIsMobileDrawerOpen(true)}
        aria-label={activeFiltersCount > 0 ? `Open filters (${activeFiltersCount} active)` : "Open filters"}
        aria-expanded={isMobileDrawerOpen}
        aria-hidden={isMobileDrawerOpen}
        tabIndex={isMobileDrawerOpen ? -1 : 0}
        className={`fixed right-4 bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] z-30 lg:hidden w-14 h-14 rounded-full bg-on-surface text-white border border-white/15 shadow-[0_10px_28px_rgba(0,0,0,0.28)] flex items-center justify-center transition-[transform,opacity] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none active:scale-95 touch-manipulation select-none [-webkit-tap-highlight-color:transparent] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-on-surface focus-visible:ring-offset-2 ${
          isMobileDrawerOpen ? "opacity-0 scale-95 pointer-events-none" : "opacity-100 scale-100"
        }`}
      >
        <SlidersHorizontal className="w-5 h-5" />
        {isPending ? (
          <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-brand text-white ring-2 ring-surface flex items-center justify-center">
            <Loader2 className="w-3 h-3 animate-spin" />
          </span>
        ) : activeFiltersCount > 0 ? (
          <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-brand text-white ring-2 ring-surface font-sans text-xs font-bold tabular-nums leading-none flex items-center justify-center">
            {activeFiltersCount}
          </span>
        ) : null}
      </button>

      {/* ─── MOBILE & TABLET SLIDE-IN DRAWER (<1024px) ─────────────────── */}
      {isMobileDrawerOpen && (
        <ShopMobileFilterDrawer
          isOpen={isMobileDrawerOpen}
          onClose={() => setIsMobileDrawerOpen(false)}
          activeFiltersCount={activeFiltersCount}
          onClearAll={handleClearAll}
        >
          {renderFilterContent()}
        </ShopMobileFilterDrawer>
      )}
    </div>
  );
}
