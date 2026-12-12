"use client";

import Link from "next/link";
import { CategoryItem, filterStorefrontCategories } from "@/lib/catalog";

interface CategoryPillNavProps {
  categories: CategoryItem[];
  className?: string;
}

export function CategoryPillNav({
  categories,
  className = "",
}: CategoryPillNavProps) {
  const activeCategories = filterStorefrontCategories(categories || []);

  if (activeCategories.length === 0) return null;

  const getHref = (cat: CategoryItem) => `/collections/${encodeURIComponent(cat.slug)}`;

  return (
    <nav
      aria-label="Quick Category Filter"
      className={`w-full overflow-x-auto hide-scrollbar py-3 px-margin-mobile md:px-margin-desktop flex items-center justify-start md:justify-center gap-2 sm:gap-2.5 ${className}`}
    >
      <Link
        href="/shop"
        className="shrink-0 px-4 py-2 min-h-[44px] inline-flex items-center rounded-full border border-on-surface bg-on-surface text-white font-sans text-xs uppercase tracking-wider font-bold transition-[background-color,border-color,color,transform] duration-150 ease-out active:scale-[0.97] hover:bg-secondary focus-visible:outline-2 focus-visible:outline-primary"
      >
        ALL CATALOG
      </Link>
      {activeCategories.map((cat) => (
        <Link
          key={cat._id}
          href={getHref(cat)}
          className="shrink-0 px-4 py-2 min-h-[44px] inline-flex items-center rounded-full border border-outline-variant/60 bg-surface-container-lowest text-on-surface font-sans text-xs uppercase tracking-wider font-semibold transition-[background-color,border-color,color,transform] duration-150 ease-out active:scale-[0.97] hover:border-on-surface hover:bg-secondary hover:text-white focus-visible:outline-2 focus-visible:outline-primary"
        >
          {cat.name}
          {typeof cat.productCount === "number" && cat.productCount > 0 && (
            <span className="ml-1.5 opacity-60 text-xs font-sans">
              ({cat.productCount})
            </span>
          )}
        </Link>
      ))}
      <Link
        href="/offers"
        className="shrink-0 px-4 py-2 min-h-[44px] inline-flex items-center rounded-full border border-amber-600/40 bg-amber-500/10 text-amber-900 dark:text-amber-200 font-sans text-xs uppercase tracking-wider font-bold transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] hover:bg-amber-500/20"
      >
        OFFERS & VOUCHERS
      </Link>
    </nav>
  );
}
