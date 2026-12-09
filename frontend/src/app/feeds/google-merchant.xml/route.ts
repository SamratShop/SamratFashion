import { NextResponse } from "next/server";
import { getServerApiBaseUrl } from "@/lib/serverApi";
import {
  buildGoogleMerchantXml,
  type MerchantFeedProduct,
  type MerchantShippingConfig,
} from "@/lib/merchantFeed";
import {
  getCachedMerchantFeed,
  setCachedMerchantFeed,
} from "@/lib/merchantFeedCache";

export const dynamic = "force-dynamic";

interface MerchantFeedApiResponse {
  success?: boolean;
  data?: {
    items?: MerchantFeedProduct[];
    hasNext?: boolean;
    shipping?: MerchantShippingConfig;
  };
}

const MAX_LKG_STALENESS_MS = 60 * 60 * 1000; // 1 hour bounded fallback
const FRESH_CACHE_TTL_MS = 60 * 1000; // 1 minute in-memory cache; cleared on /api/revalidate
const REQUEST_TIMEOUT_MS = 10_000;

async function fetchAllMerchantProducts(): Promise<{
  products: MerchantFeedProduct[];
  shipping: MerchantShippingConfig;
}> {
  const baseUrl = getServerApiBaseUrl();
  const allProducts: MerchantFeedProduct[] = [];
  let shipping: MerchantShippingConfig = {
    freeShippingThreshold: 999,
    standardShippingFee: 100,
  };

  let page = 1;
  let hasNext = true;
  const maxPages = 50; // Safety bound (up to 10,000 products at 200/page)

  while (hasNext && page <= maxPages) {
    const res = await fetch(`${baseUrl}/catalog/merchant-feed?page=${page}&limit=200`, {
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { Accept: "application/json" },
    });

    if (!res.ok) {
      throw new Error(`Merchant feed backend returned HTTP ${res.status} on page ${page}`);
    }

    const payload = (await res.json()) as MerchantFeedApiResponse;
    const items = payload?.data?.items;
    if (!Array.isArray(items)) {
      throw new Error("Invalid merchant feed payload from backend");
    }

    if (page === 1 && payload?.data?.shipping) {
      shipping = payload.data.shipping;
    }

    allProducts.push(...items);
    hasNext = Boolean(payload?.data?.hasNext);
    page++;
  }

  return { products: allProducts, shipping };
}

export async function GET() {
  const now = Date.now();
  const cachedFeed = getCachedMerchantFeed();
  if (cachedFeed && now - cachedFeed.generatedAt < FRESH_CACHE_TTL_MS) {
    return new NextResponse(cachedFeed.xml, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, max-age=300, s-maxage=300, stale-while-revalidate=600",
        "X-Feed-Cache": "hit",
        "X-Feed-Items": String(cachedFeed.itemCount),
      },
    });
  }

  try {
    const { products, shipping } = await fetchAllMerchantProducts();
    const { xml, itemCount, skippedCount } = buildGoogleMerchantXml(products, shipping);

    if (skippedCount > 0) {
      console.warn(`[MerchantFeed] Skipped ${skippedCount} ineligible/incomplete variants.`);
    }

    setCachedMerchantFeed({ xml, itemCount, generatedAt: now });

    return new NextResponse(xml, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, max-age=300, s-maxage=300, stale-while-revalidate=600",
        "X-Feed-Cache": "miss",
        "X-Feed-Items": String(itemCount),
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[MerchantFeed] Generation failed: ${message}`);

    if (cachedFeed && now - cachedFeed.generatedAt <= MAX_LKG_STALENESS_MS) {
      return new NextResponse(cachedFeed.xml, {
        status: 200,
        headers: {
          "Content-Type": "application/xml; charset=utf-8",
          "Cache-Control": "public, max-age=60, s-maxage=60",
          "X-Feed-Cache": "stale-lkg",
          "X-Feed-Items": String(cachedFeed.itemCount),
        },
      });
    }

    return new NextResponse("Merchant feed temporarily unavailable", {
      status: 503,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Retry-After": "300",
      },
    });
  }
}
