import type { Metadata } from "next";
import { cache } from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowRight } from "lucide-react";
import { api } from "@/lib/api";
import { serverFetch } from "@/lib/serverApi";
import { getActiveCategories, filterStorefrontCategories, CategoryItem } from "@/lib/catalog";
import { optimizeCloudinaryUrl } from "@/lib/imageUtils";
import dynamic from "next/dynamic";
import { HeroBannerSlider, HeroBannerItem } from "@/components/storefront/HeroBannerSlider";
import { MarqueeTicker } from "@/components/storefront/MarqueeTicker";
import { CategoryPillNav } from "@/components/storefront/CategoryPillNav";

const TabbedDropsSection = dynamic(
  () => import("@/components/storefront/TabbedDropsSection").then((m) => m.TabbedDropsSection),
  { ssr: true }
);
const GarmentAnatomySection = dynamic(
  () => import("@/components/storefront/GarmentAnatomySection").then((m) => m.GarmentAnatomySection),
  { ssr: true }
);
const InteractiveCampaignCards = dynamic(
  () => import("@/components/storefront/InteractiveCampaignCards").then((m) => m.InteractiveCampaignCards),
  { ssr: true }
);
const TrustPillarsBar = dynamic(
  () => import("@/components/storefront/TrustPillarsBar").then((m) => m.TrustPillarsBar),
  { ssr: true }
);
import { ProductCardProps } from "@/components/catalog/ProductCard";
import { JsonLd } from "@/components/seo/JsonLd";
import { getBreadcrumbJsonLd, getFaqPageJsonLd, getCategoryFaqs } from "@/lib/seo";
export const revalidate = 60;

export const metadata: Metadata = {
  title: {
    absolute: "Virasat Club | Tailored Indian Menswear & Nehru Jackets",
  },
  description:
    "Shop tailored Indian menswear, classic Nehru jackets, Safari-style Modi vests, and coti for festive & formal dressing. Express Pan-India delivery & secure Razorpay checkout.",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    title: "Virasat Club | Tailored Indian Menswear & Nehru Jackets",
    description:
      "Shop tailored Indian menswear, classic Nehru jackets, Safari-style Modi vests, and coti for festive & formal dressing. Express Pan-India delivery & secure Razorpay checkout.",
    url: "/",
  },
};
interface PromoBannerItem {
  _id?: string;
  title: string;
  subtitle?: string;
  image: string;
  ctaLabel?: string;
  ctaUrl?: string;
}

interface CampaignBannerRef {
  _id?: string;
  title?: string;
  subtitle?: string;
  image: string;
  mobileImage?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  textColor?: "LIGHT" | "DARK";
  textAlignment?: "LEFT" | "CENTER" | "RIGHT";
  overlayStrength?: "NONE" | "LIGHT" | "MEDIUM" | "HEAVY";
}

interface ActiveCampaignItem {
  _id?: string;
  name: string;
  slug?: string;
  description?: string;
  discountTag?: string;
  couponId?: {
    code?: string;
    discountValue?: number;
    discountType?: string;
  };
  bannerIds?: CampaignBannerRef[];
}

interface HomepageData {
  trendingProducts?: ProductCardProps[];
  trending?: ProductCardProps[];
  newArrivals?: ProductCardProps[];
  featuredThemes?: Array<{ _id?: string; name: string; slug: string; thumbnail?: string }>;
  categories?: CategoryItem[];
}

// Server component data fetching
const getHomepageData = cache(async function getHomepageData(): Promise<HomepageData | null> {
  const cachedRes = await serverFetch<{ success?: boolean; data?: HomepageData }>("/catalog/homepage", {
    revalidate: 60,
    tags: ["catalog"],
  });
  if (cachedRes?.data) return cachedRes.data;

  try {
    const res = await api.get("/catalog/homepage");
    return (res.data?.data as HomepageData) || null;
  } catch (error) {
    console.error("Failed to fetch homepage data", error);
    return null;
  }
});

const getHeroBanners = cache(async function getHeroBanners(): Promise<HeroBannerItem[]> {
  const cachedRes = await serverFetch<{ success?: boolean; data?: HeroBannerItem[] }>("/catalog/banners", {
    params: { position: "HERO" },
    revalidate: 60,
    tags: ["catalog"],
  });
  if (cachedRes?.success && Array.isArray(cachedRes.data)) {
    return cachedRes.data;
  }

  try {
    const res = await api.get("/catalog/banners?position=HERO");
    if (res.data?.success && Array.isArray(res.data.data) && res.data.data.length > 0) {
      return res.data.data;
    }
    return [];
  } catch (error) {
    console.error("Failed to fetch CMS hero banners", error);
    return [];
  }
});

const getPromotionalBanners = cache(async function getPromotionalBanners(): Promise<PromoBannerItem[]> {
  const cachedRes = await serverFetch<{ success?: boolean; data?: PromoBannerItem[] }>("/catalog/banners", {
    params: { position: "PROMOTIONAL_TILE" },
    revalidate: 60,
    tags: ["catalog"],
  });
  if (cachedRes?.success && Array.isArray(cachedRes.data)) {
    return cachedRes.data;
  }

  try {
    const res = await api.get("/catalog/banners?position=PROMOTIONAL_TILE");
    if (res.data?.success && Array.isArray(res.data.data)) {
      return res.data.data as PromoBannerItem[];
    }
    return [];
  } catch (error) {
    console.error("Failed to fetch promotional banners", error);
    return [];
  }
});

const getFeaturedCampaigns = cache(async function getFeaturedCampaigns(): Promise<ActiveCampaignItem[]> {
  const cachedRes = await serverFetch<{ success?: boolean; data?: ActiveCampaignItem[] }>("/catalog/campaigns/active", {
    revalidate: 60,
    tags: ["catalog"],
  });
  if (cachedRes?.success && Array.isArray(cachedRes.data)) {
    return cachedRes.data;
  }

  try {
    const res = await api.get("/catalog/campaigns/active");
    if (res.data?.success && Array.isArray(res.data.data)) {
      return res.data.data as ActiveCampaignItem[];
    }
    return [];
  } catch (error) {
    console.error("Failed to fetch active campaigns", error);
    return [];
  }
});

export default async function Homepage() {
  const [data, heroBanners, categories, promoBanners, activeCampaigns] = await Promise.all([
    getHomepageData(),
    getHeroBanners(),
    getActiveCategories(),
    getPromotionalBanners(),
    getFeaturedCampaigns(),
  ]);
  const trendingProducts = data?.trendingProducts || data?.trending || [];
  const newArrivals = data?.newArrivals || [];
  const featuredThemes = data?.featuredThemes || [];

  const allCategories: CategoryItem[] = filterStorefrontCategories(
    categories && categories.length > 0 ? categories : (data?.categories || [])
  );
  const rootCategories = allCategories
    .filter((c: CategoryItem) => {
      if (c.parentCategory) {
        if (typeof c.parentCategory === "string" && c.parentCategory.trim().length > 0) return false;
        if (typeof c.parentCategory === "object" && c.parentCategory._id) return false;
      }
      return true;
    })
    .sort((a: CategoryItem, b: CategoryItem) => (a.displayOrder || 0) - (b.displayOrder || 0));
  const firstCategory = rootCategories.length > 0 ? rootCategories[0] : null;

  const getRootCategoryHref = (cat: { slug: string }) => {
    return `/shop?category=${encodeURIComponent(cat.slug)}`;
  };

  return (
    <main id="main-content" tabIndex={-1} className="w-full flex flex-col items-center pb-24 lg:pb-0 outline-none">
      <JsonLd id="homepage-breadcrumb-jsonld" data={getBreadcrumbJsonLd([{ name: "Home", url: "/" }])} />
      <JsonLd id="homepage-faq-jsonld" data={getFaqPageJsonLd(getCategoryFaqs())} />

      {/* Hero Section - Dynamic Auto-Sliding Editorial Streetwear Carousel */}
      {(() => {
        let displayHeroBanners: HeroBannerItem[] = Array.isArray(heroBanners) ? [...heroBanners] : [];

        // Synthesize banners from active campaigns if no explicit hero banners exist
        if (displayHeroBanners.length === 0 && Array.isArray(activeCampaigns)) {
          activeCampaigns.forEach((camp: ActiveCampaignItem) => {
            if (Array.isArray(camp.bannerIds)) {
              camp.bannerIds.forEach((b: CampaignBannerRef) => {
                if (b && typeof b === "object" && b.image) {
                  displayHeroBanners.push({
                    _id: b._id,
                    title: b.title || camp.name,
                    subtitle: b.subtitle || camp.description,
                    image: b.image,
                    mobileImage: b.mobileImage,
                    ctaLabel: b.ctaLabel || "EXPLORE CAMPAIGN",
                    ctaUrl: b.ctaUrl || `/shop?campaign=${encodeURIComponent(camp.slug || "")}`,
                    campaignTag: camp.discountTag || "SPECIAL DROP",
                    textColor: b.textColor || "LIGHT",
                    textAlignment: b.textAlignment || "LEFT",
                    overlayStrength: b.overlayStrength || "LIGHT",
                  });
                }
              });
            }
          });
        }

        // Fallback default slide if no banners exist in CMS
        if (displayHeroBanners.length === 0) {
          displayHeroBanners = [
            {
              _id: "default-menswear-hero",
              image: "https://images.unsplash.com/photo-1552374196-1ab2a1c593e8?q=75&w=1920&auto=format&fit=crop",
              mobileImage: "https://images.unsplash.com/photo-1552374196-1ab2a1c593e8?q=75&w=640&auto=format&fit=crop",
              title: "Tailored Indian Menswear & Nehru Jackets | Virasat Club 2026",
              subtitle: "Structured Nehru jackets, coti, and festive menswear crafted in breathable woven fabrics with express shipping across India.",
              ctaLabel: firstCategory ? `EXPLORE ${firstCategory.name.toUpperCase()}` : "EXPLORE COLLECTION",
              ctaUrl: firstCategory ? `/shop?category=${encodeURIComponent(firstCategory.slug)}` : "/shop",
              campaignTag: "EDITION 2026",
              textColor: "LIGHT",
              textAlignment: "LEFT",
              overlayStrength: "LIGHT",
            },
          ];
        }

        return <HeroBannerSlider banners={displayHeroBanners} />;
      })()}

      {/* Infinite Kinetic Streetwear Marquee Ticker */}
      <MarqueeTicker />

      {/* Quick Category Jump Navigation Bar */}
      <section className="w-full bg-surface border-b border-outline-variant/30 py-1">
        <CategoryPillNav categories={rootCategories} />
      </section>

      {/* Men's Streetwear Collections Grid */}
      <section id="collections-capsules" className="py-12 md:py-20 bg-surface w-full border-b border-outline-variant/30 flex justify-center">
        <div className="w-full max-w-container-max mx-auto px-margin-mobile md:px-margin-desktop">
          <div className="flex flex-col md:flex-row md:items-end justify-between mb-6 sm:mb-10 gap-2 sm:gap-3">
            <div>
              <h2 className="font-headline-lg text-2xl md:text-4xl font-bold text-on-surface uppercase tracking-tight">
                COLLECTIONS &amp; CAPSULES
              </h2>
            </div>
            <Link href="/shop" className="font-sans text-xs text-on-surface hover:text-brand font-bold transition-colors flex items-center gap-1.5 uppercase tracking-wider">
              <span>View Full Catalog</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {rootCategories.length > 0 ? (
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4 md:gap-6">
              {rootCategories.map((cat) => {
                const hasValidImage = Boolean(cat.image && (cat.image.startsWith("http://") || cat.image.startsWith("https://") || cat.image.startsWith("/")));
                const href = getRootCategoryHref(cat);
                return (
                  <div
                    key={cat._id}
                    className="h-full transition-transform duration-200 hover:-translate-y-1"
                  >
                    <Link
                      href={href}
                      className="group relative h-60 sm:h-80 md:h-96 rounded-lg overflow-hidden border border-outline-variant/40 bg-secondary flex flex-col justify-end p-3.5 sm:p-6 streetwear-card block"
                    >
                    {hasValidImage ? (
                      <Image
                        src={optimizeCloudinaryUrl(cat.image as string, 600)}
                        alt={cat.name}
                        fill
                        sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
                        className="object-cover object-center opacity-70 group-hover:scale-105 group-hover:opacity-85 transition-[transform,opacity] duration-500"
                      />
                    ) : (
                      <div className="absolute inset-0 bg-gradient-to-br from-secondary via-on-surface to-secondary flex flex-col items-center justify-center p-6 border border-on-secondary-fixed-variant/60">
                        <div className="w-12 h-12 rounded-xs border border-brand-border/40 bg-brand/20 flex items-center justify-center mb-3">
                          <span className="font-sans text-sm font-bold text-inverse-on-surface">
                            {cat.name.slice(0, 2).toUpperCase()}
                          </span>
                        </div>
                        <span className="font-sans text-xs tracking-[0.08em] uppercase text-secondary-fixed-dim">
                          VIRASAT CLUB
                        </span>
                      </div>
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-on-surface via-on-surface/30 to-transparent"></div>
                    <div className="relative z-10 space-y-1">
                      <span className="font-sans text-xs tracking-[0.08em] uppercase text-brand-border font-bold">
                        {typeof cat.productCount === "number" && cat.productCount > 0 ? `${cat.productCount} DROPS` : "CAPSULE"}
                      </span>
                      <h3 className="font-headline-sm text-lg md:text-xl font-bold text-white uppercase tracking-tight">
                        {cat.name}
                      </h3>
                      {cat.description && (
                        <p className="text-xs text-surface-dim line-clamp-1">{cat.description}</p>
                      )}
                    </div>
                    </Link>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="py-12 px-6 text-center border border-dashed border-outline-variant/40 rounded-xl bg-surface-container-low max-w-xl mx-auto">
              <p className="font-sans text-xs uppercase tracking-[0.08em] text-primary font-bold mb-1">CAPSULES IN PREPARATION</p>
              <p className="font-body-md text-xs sm:text-sm text-on-surface-variant">
                New menswear collections are currently being curated. Explore our full catalog below.
              </p>
            </div>
          )}
        </div>
      </section>

      {/* Unified Tabbed Drops Showcase (Trending & New Arrivals) */}
      <TabbedDropsSection
        trendingProducts={trendingProducts}
        newArrivals={newArrivals}
      />

      {/* Featured Theme Collections */}
      {featuredThemes.length > 0 && (
        <section className="py-12 md:py-20 bg-on-surface text-white w-full flex justify-center border-b border-on-secondary-fixed-variant/60">
          <div className="w-full max-w-container-max mx-auto px-margin-mobile md:px-margin-desktop">
            <div className="max-w-2xl mb-8 sm:mb-12">
              <h2 className="font-headline-lg text-2xl md:text-4xl font-bold uppercase tracking-tight text-white">
                THEMATIC CAPSULES
              </h2>
              <p className="text-secondary-fixed-dim text-xs sm:text-sm mt-2 leading-relaxed">
                Curated seasonal collections crafted for festive occasions, formal gatherings, and everyday comfort.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
              {featuredThemes.map((theme: { _id?: string; name: string; slug: string; thumbnail?: string }) => (
                <Link
                  key={theme.slug}
                  href={`/shop?theme=${theme.slug}`}
                  className="group relative h-64 sm:h-80 md:h-96 rounded-lg overflow-hidden border border-on-secondary-fixed-variant/60 bg-secondary flex flex-col justify-end p-5 sm:p-8"
                >
                  {theme.thumbnail && (
                    <Image
                      src={theme.thumbnail}
                      alt={theme.name}
                      fill
                      className="object-cover opacity-60 group-hover:scale-105 group-hover:opacity-75 transition-all duration-700"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-on-surface via-on-surface/40 to-transparent"></div>
                  <div className="relative z-10 space-y-2">
                    <span className="font-sans text-xs uppercase tracking-[0.08em] text-secondary-fixed-dim font-semibold">CAPSULE RELEASE</span>
                    <h3 className="font-headline-sm text-2xl font-bold uppercase text-white tracking-tight">{theme.name}</h3>
                    <span className="inline-flex items-center gap-1 font-sans text-xs text-surface-dim group-hover:text-white transition-colors uppercase pt-1 font-bold">
                      <span>Shop Collection</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Craftsmanship & Garment Philosophy */}
      <GarmentAnatomySection />

      {/* Buyer Confidence & Guarantees Trust Bar */}
      <TrustPillarsBar />

      {/* Dynamic Offers & Promotional Discount Banners */}
      <section className="py-12 md:py-20 bg-surface w-full flex justify-center">
        <div className="w-full max-w-container-max mx-auto px-margin-mobile md:px-margin-desktop space-y-8">
          {/* 1-Click Interactive Campaigns Showcase */}
          <InteractiveCampaignCards campaigns={activeCampaigns} />

          {/* Promotional Banners Grid */}
          {promoBanners.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
              {promoBanners.slice(0, 3).map((b: { _id?: string; title: string; subtitle?: string; image: string; ctaLabel?: string; ctaUrl?: string }) => (
                <div
                  key={b._id || b.title}
                  className="group relative h-64 sm:h-72 rounded-2xl overflow-hidden border border-on-secondary-fixed-variant/60 bg-secondary flex flex-col justify-end p-6"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={b.image}
                    alt={b.title}
                    className="absolute inset-0 w-full h-full object-cover opacity-60 group-hover:scale-105 group-hover:opacity-75 transition-all duration-700"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-on-surface via-on-surface/40 to-transparent"></div>
                  <div className="relative z-10 space-y-2">
                    <span className="font-sans text-xs uppercase tracking-[0.08em] text-secondary-fixed-dim font-semibold">
                      FEATURED PROMO
                    </span>
                    <h4 className="font-headline-sm text-xl font-bold uppercase text-white tracking-tight">
                      {b.title}
                    </h4>
                    {b.subtitle && (
                      <p className="text-surface-dim text-xs line-clamp-2">{b.subtitle}</p>
                    )}
                    <Link
                      href={b.ctaUrl || "/shop"}
                      className="inline-flex items-center gap-1 font-sans text-xs text-surface-dim group-hover:text-white transition-colors uppercase pt-2 font-bold"
                    >
                      <span>{b.ctaLabel || "SHOP DROP"}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
