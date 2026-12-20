import type { Metadata } from "next";
import { api } from "@/lib/api";
import { serverFetch } from "@/lib/serverApi";
import { ShopCatalogLayout } from "@/components/catalog/ShopCatalogLayout";
import { ShopProductGrid } from "@/components/catalog/ShopProductGrid";
import { ProductCardProps } from "@/components/catalog/ProductCard";
import { getActiveCategories, getActiveThemes, filterStorefrontCategories } from "@/lib/catalog";
import { getBreadcrumbJsonLd, getCollectionPageJsonLd, getFaqPageJsonLd, getCategoryFaqs } from "@/lib/seo";
import { JsonLd } from "@/components/seo/JsonLd";

export const revalidate = 60;

interface ProductsApiResponse {
  success?: boolean;
  data?: {
    items?: RawCatalogProduct[];
    products?: RawCatalogProduct[];
    total?: number;
  };
}

async function getProducts(searchParams: { [key: string]: string | string[] | undefined }) {
  const queryParams: Record<string, string | Array<string>> = {};
  Object.entries(searchParams).forEach(([key, value]) => {
    if (typeof value === "string") queryParams[key] = value;
    else if (Array.isArray(value)) queryParams[key] = value;
  });

  const serverData = await serverFetch<ProductsApiResponse>("/catalog/products", {
    params: queryParams,
    revalidate: 60,
    tags: ["catalog"],
  });

  if (serverData?.data) {
    return serverData;
  }

  try {
    const params = new URLSearchParams();
    Object.entries(queryParams).forEach(([k, v]) => {
      if (Array.isArray(v)) v.forEach((val) => params.append(k, val));
      else params.append(k, v);
    });
    const res = await api.get("/catalog/products", { params });
    return res.data;
  } catch (error) {
    console.error("Failed to fetch products", error);
    return { data: { items: [], total: 0 } };
  }
}

import { ShopSearchTracker } from "@/components/catalog/ShopSearchTracker";
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}): Promise<Metadata> {
  const resolvedSearchParams = (await searchParams) || {};
  const cat = typeof resolvedSearchParams.category === "string" ? resolvedSearchParams.category : "";
  const theme = typeof resolvedSearchParams.theme === "string" ? resolvedSearchParams.theme : "";
  const q = typeof resolvedSearchParams.search === "string" ? resolvedSearchParams.search : typeof resolvedSearchParams.q === "string" ? resolvedSearchParams.q : "";

  let title = "Shop Tailored Menswear & Nehru Jackets";
  let description =
    "Explore tailored Indian menswear, classic 3-pocket Nehru jackets, and coti for festive and formal occasions at Virasat Club. Express Pan-India delivery & secure Razorpay checkout.";

  if (cat) {
    const formattedCat = cat.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    title = `${formattedCat} Menswear Collection`;
    description = `Shop the latest ${formattedCat} collection online at Virasat Club India. Breathable woven fabrics, tailored fits, and fast express shipping.`;
  } else if (theme) {
    const formattedTheme = theme.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    title = `${formattedTheme} Collection`;
    description = `Discover ${formattedTheme} menswear crafted in breathable woven fabrics with express delivery across India.`;
  } else if (q) {
    title = `Search results for "${q}"`;
    description = `Browse results for "${q}" across the Virasat Club tailored menswear catalog.`;
  }

  const canonicalPath = cat
    ? `/collections/${encodeURIComponent(cat)}`
    : theme
    ? `/shop?theme=${encodeURIComponent(theme)}`
    : "/shop";

  return {
    title,
    description,
    alternates: {
      canonical: canonicalPath,
    },
    openGraph: {
      title,
      description,
      url: canonicalPath,
      type: "website",
    },
  };
}


interface CatalogVariantItem {
  _id?: string;
  sku?: string;
  color?: string;
  hexCode?: string;
  images?: string[];
  size?: string;
  additionalPrice?: number;
  stock?: number;
  isAvailable?: boolean;
}

interface RawCatalogProduct extends Omit<ProductCardProps, "variants"> {
  variants?: CatalogVariantItem[];
}

export default async function ShopPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const resolvedSearchParams = (await searchParams) || {};
  const [resData, rawCategories, themes] = await Promise.all([
    getProducts(resolvedSearchParams),
    getActiveCategories(),
    getActiveThemes(),
  ]);
  const baseCategories = filterStorefrontCategories(rawCategories || []);
  const categoryFacets = resData?.data?.facets?.categories as Record<string, number> | undefined;
  const themeFacets = resData?.data?.facets?.themes as Record<string, number> | undefined;

  const categories = categoryFacets
    ? baseCategories.map((cat) => {
        const direct = categoryFacets[cat._id] ?? 0;
        const childrenSum = baseCategories
          .filter((c) => {
            const pId = typeof c.parentCategory === "string" ? c.parentCategory : c.parentCategory?._id;
            return pId === cat._id;
          })
          .reduce((sum, child) => sum + (categoryFacets[child._id] ?? 0), 0);
        return { ...cat, productCount: direct + childrenSum };
      })
    : baseCategories;

  const filteredThemes = themeFacets
    ? (themes || []).map((t: any) => ({ ...t, productCount: themeFacets[t._id] ?? 0 }))
    : themes;
  const rawProducts = (resData?.data?.items || resData?.data?.products || []) as RawCatalogProduct[];
  const rawTotal = typeof resData?.data?.total === "number" ? resData.data.total : 0;

  const activeQuery = typeof resolvedSearchParams.search === "string" ? resolvedSearchParams.search : typeof resolvedSearchParams.q === "string" ? resolvedSearchParams.q : "";
  const searchTokens = activeQuery
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  // Expand products by unique colorway so each colorway gets its own dedicated card in All Drops
  const products: ProductCardProps[] = rawProducts.flatMap((p: RawCatalogProduct) => {
    const variants = Array.isArray(p.variants) ? p.variants : [];
    const uniqueColorsMap = new Map<string, { color: string; hexCode?: string; images: string[]; variantId?: string }>();
    variants.forEach((v: CatalogVariantItem) => {
      const c = (v.color || "").trim();
      if (!c) return;
      const key = c.toLowerCase();
      const vId = v._id ? String(v._id) : v.sku;
      if (!uniqueColorsMap.has(key)) {
        uniqueColorsMap.set(key, {
          color: c,
          hexCode: v.hexCode,
          images: Array.isArray(v.images) && v.images.length > 0 ? v.images : [],
          variantId: vId,
        });
      } else {
        const existing = uniqueColorsMap.get(key)!;
        if ((!existing.images || existing.images.length === 0) && Array.isArray(v.images) && v.images.length > 0) {
          existing.images = v.images;
        }
        if (!existing.variantId && vId) {
          existing.variantId = vId;
        }
      }
    });
    const allUniqueColors = Array.from(uniqueColorsMap.values());
    const matchedColors =
      searchTokens.length > 0
        ? allUniqueColors.filter((uc) => {
            const lowerColor = uc.color.toLowerCase();
            const colorWords = lowerColor.split(/\s+/);
            return searchTokens.some(
              (token) =>
                colorWords.includes(token) ||
                (token.length >= 3 && lowerColor.includes(token))
            );
          })
        : [];
    const uniqueColors = matchedColors.length > 0 ? matchedColors : allUniqueColors;
    const validVariants = variants
      .filter((v): v is CatalogVariantItem & { color: string } => typeof v.color === "string" && v.color.trim().length > 0)
      .map((v) => ({
        color: v.color.trim(),
        hexCode: v.hexCode,
        additionalPrice: v.additionalPrice,
        stock: v.stock,
        isAvailable: v.isAvailable,
      }));

    // If product has 0 or 1 colorway, output standard single card
    if (uniqueColors.length <= 1) {
      const singleColor = uniqueColors[0];
      const singleVariantId = singleColor?.variantId || (variants[0]?._id ? String(variants[0]._id) : variants[0]?.sku);
      return [{
        ...p,
        _id: p._id,
        productId: p._id,
        cardKey: p._id,
        selectedColor: singleColor?.color,
        selectedColorHex: singleColor?.hexCode,
        variantId: singleVariantId,
        images: singleColor?.images?.length ? singleColor.images : p.images,
        variants: validVariants,
      }];
    }

    // If product has 2+ distinct colors, expand into dedicated cards per colorway
    return uniqueColors.map((uc) => {
      const colorImages = uc.images && uc.images.length > 0 ? uc.images : p.images;
      return {
        ...p,
        _id: p._id,
        productId: p._id,
        cardKey: `${p._id}-${uc.color.replace(/\s+/g, "-")}`,
        name: p.name,
        selectedColor: uc.color,
        selectedColorHex: uc.hexCode,
        variantId: uc.variantId,
        images: colorImages,
        variants: validVariants,
      };
    });
  });

  const total = rawTotal;
  const activeCat = typeof resolvedSearchParams.category === "string" ? resolvedSearchParams.category : "";
  const activeTheme = typeof resolvedSearchParams.theme === "string" ? resolvedSearchParams.theme : "";
  const currentSort = typeof resolvedSearchParams.sort === "string" ? resolvedSearchParams.sort : "";

  const collectionTitle = activeCat
    ? `${activeCat.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())} Menswear Collection`
    : "Tailored Menswear & Nehru Jackets";
  const collectionDesc = activeCat
    ? `Shop the latest ${activeCat} collection online at Virasat Club India. Breathable woven fabrics, tailored fits, and fast express shipping.`
    : "Classic 3-pocket Nehru jackets, coti, and tailored Indian menswear crafted for festive and formal dressing.";
  const collectionCanonical = activeCat
    ? `/shop?category=${encodeURIComponent(activeCat)}`
    : activeTheme
    ? `/shop?theme=${encodeURIComponent(activeTheme)}`
    : "/shop";

  return (
    <main id="main-content" tabIndex={-1} className="flex-grow w-full max-w-container-max mx-auto px-margin-mobile md:px-margin-desktop pt-3 sm:pt-4 md:pt-5 pb-28 lg:pb-12 outline-none">
      <JsonLd
        id="shop-breadcrumbs-jsonld"
        data={getBreadcrumbJsonLd([
          { name: "Home", url: "/" },
          { name: "Shop", url: "/shop" },
          ...(activeCat ? [{ name: activeCat.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()), url: collectionCanonical }] : []),
        ])}
      />
      <JsonLd
        id="shop-collection-jsonld"
        data={getCollectionPageJsonLd(
          collectionTitle,
          collectionDesc,
          collectionCanonical
        )}
      />
      <JsonLd
        id="shop-faqs-jsonld"
        data={getFaqPageJsonLd(getCategoryFaqs(activeCat))}
      />
      <ShopSearchTracker query={activeQuery} totalResults={total} />
      <ShopCatalogLayout
        products={products}
        total={total}
        currentSort={currentSort}
        activeQuery={activeQuery}
        categories={categories}
        themes={filteredThemes}
      >
        <ShopProductGrid
          products={products}
          total={total}
        />
      </ShopCatalogLayout>
    </main>
  );
}
