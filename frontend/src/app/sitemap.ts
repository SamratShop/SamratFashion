import { MetadataRoute } from "next";
import { getActiveCategories, filterStorefrontCategories } from "@/lib/catalog";
import { SITE_URL } from "@/lib/seo";
import { translateCloudinaryUrlToR2 } from "@/lib/imageUtils";
import { getServerApiBaseUrl } from "@/lib/serverApi";

export const revalidate = 300;

interface SitemapProductItem {
  slug?: string;
  name?: string;
  status?: string;
  updatedAt?: string;
  createdAt?: string;
  images?: string[];
  variants?: Array<{ images?: string[] }>;
}

interface SitemapProductsResponse {
  data?: {
    items?: SitemapProductItem[];
    products?: SitemapProductItem[];
    hasNext?: boolean;
  };
}

async function fetchAllActiveProductsForSitemap(): Promise<SitemapProductItem[]> {
  const baseUrl = getServerApiBaseUrl();
  const allItems: SitemapProductItem[] = [];
  let page = 1;
  let hasNext = true;
  const maxPages = 100; // Up to 10,000 products per sitemap

  while (hasNext && page <= maxPages) {
    const res = await fetch(`${baseUrl}/catalog/products?page=${page}&limit=100`, {
      next: { revalidate: 300, tags: ["catalog"] },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      throw new Error(`Sitemap products fetch failed with HTTP ${res.status} on page ${page}`);
    }
    const json = (await res.json()) as SitemapProductsResponse;
    const items = json?.data?.items || json?.data?.products || [];
    if (!Array.isArray(items) || items.length === 0) break;

    allItems.push(...items);
    hasNext = Boolean(json?.data?.hasNext);
    page++;
  }

  return allItems;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = SITE_URL;
  const seenUrls = new Set<string>();
  const entries: MetadataRoute.Sitemap = [];

  const pushEntry = (entry: MetadataRoute.Sitemap[number]) => {
    if (seenUrls.has(entry.url)) return;
    seenUrls.add(entry.url);
    entries.push(entry);
  };

  // Static core routes (omit volatile `now` lastModified so Google only re-crawls on real changes)
  const staticPaths: Array<{ path: string; changeFrequency: "daily" | "weekly" | "monthly"; priority: number }> = [
    { path: "", changeFrequency: "daily", priority: 1.0 },
    { path: "/shop", changeFrequency: "daily", priority: 0.9 },
    { path: "/offers", changeFrequency: "daily", priority: 0.8 },
    { path: "/support", changeFrequency: "weekly", priority: 0.6 },
    { path: "/terms", changeFrequency: "monthly", priority: 0.4 },
    { path: "/privacy", changeFrequency: "monthly", priority: 0.4 },
    { path: "/shipping-returns", changeFrequency: "monthly", priority: 0.4 },
  ];

  for (const s of staticPaths) {
    pushEntry({
      url: `${baseUrl}${s.path}`,
      changeFrequency: s.changeFrequency,
      priority: s.priority,
    });
  }

  // Category landing pages (/collections/[slug])
  try {
    const rawCategories = await getActiveCategories();
    const categories = filterStorefrontCategories(rawCategories || []);
    for (const c of categories) {
      const slug = (c.slug || "").trim();
      const hasProducts = typeof c.productCount !== "number" || c.productCount > 0;
      if (!slug || !hasProducts) continue;
      pushEntry({
        url: `${baseUrl}/collections/${encodeURIComponent(slug)}`,
        ...(c.updatedAt ? { lastModified: new Date(c.updatedAt) } : {}),
        changeFrequency: "weekly",
        priority: 0.8,
      });
    }
  } catch (error) {
    console.warn("Could not fetch categories during sitemap generation:", error);
  }

  // All active products (paginated)
  try {
    const items = await fetchAllActiveProductsForSitemap();
    for (const p of items) {
      if (!p.slug) continue;
      if (p.slug === "testing-product" || p.slug.startsWith("test-")) continue;
      if (p.name && p.name.toLowerCase().includes("testing")) continue;
      if (p.status && p.status !== "ACTIVE") continue;

      const rawImages = [
        ...(Array.isArray(p.images) ? p.images : []),
        ...(Array.isArray(p.variants) ? p.variants.flatMap((v) => v.images || []) : []),
      ];
      const uniqueImages = Array.from(
        new Set(
          rawImages
            .map((img) => translateCloudinaryUrlToR2(img))
            .filter((img) => Boolean(img) && img.startsWith("https://"))
        )
      ).slice(0, 10);

      const lastMod = p.updatedAt
        ? new Date(p.updatedAt)
        : p.createdAt
          ? new Date(p.createdAt)
          : undefined;

      pushEntry({
        url: `${baseUrl}/shop/${encodeURIComponent(p.slug)}`,
        ...(lastMod ? { lastModified: lastMod } : {}),
        changeFrequency: "daily",
        priority: 0.8,
        ...(uniqueImages.length > 0 ? { images: uniqueImages } : {}),
      });
    }
  } catch (error) {
    console.error("Could not fetch catalog products during sitemap generation:", error);
  }

  return entries;
}
