import type { Metadata } from "next";
import { api } from "@/lib/api";
import { PDPClient } from "@/components/catalog/PDPClient";
import { notFound } from "next/navigation";
import { serverFetch } from "@/lib/serverApi";
import {
  SITE_URL,
  GEO_METADATA_OTHER,
  computeEffectiveSellingPrice,
  buildProductImageAlt,
} from "@/lib/seo";
import { translateCloudinaryUrlToR2 } from "@/lib/imageUtils";

export const dynamic = "force-dynamic";

function safeDecodeParam(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || typeof raw !== "string") return undefined;
  try {
    return decodeURIComponent(raw).trim() || undefined;
  } catch {
    return raw.trim() || undefined;
  }
}

interface RecommendationsData {
  recommendations: Array<{
    _id: string;
    slug: string;
    name: string;
    images: string[];
    basePrice: number;
    mrp?: number;
    discount?: number;
    averageRating?: number;
    reviewCount?: number;
    isNewArrival?: boolean;
    isBestSeller?: boolean;
    tags?: string[];
    variants?: Array<{
      color: string;
      hexCode?: string;
    }>;
  }>;
  pairingTitle?: string;
  total?: number;
}

export async function getProductBySlug(slug: string) {
  const cached = await serverFetch<{ success: boolean; data: any }>(`/catalog/products/${slug}`, {
    revalidate: 60,
    tags: ["catalog", `product:${slug}`],
  });
  if (cached?.data) return cached.data;

  try {
    const res = await api.get(`/catalog/products/${slug}`);
    return res.data?.data || null;
  } catch (error: unknown) {
    if (error && typeof error === "object" && "response" in error) {
      const resp = error.response;
      if (resp && typeof resp === "object" && "status" in resp && resp.status === 404) {
        return null;
      }
    }
    console.error("Failed to fetch product details", error);
    return null;
  }
}

async function getRecommendations(slug: string): Promise<RecommendationsData | null> {
  const cached = await serverFetch<{ success: boolean; data: RecommendationsData }>(
    `/catalog/products/${slug}/recommendations`,
    { revalidate: 60, tags: ["catalog", `product:${slug}`] }
  );
  if (cached?.data) return cached.data;

  try {
    const res = await api.get(`/catalog/products/${slug}/recommendations`);
    return res.data?.data || null;
  } catch (error: unknown) {
    console.error("Failed to fetch product recommendations", error);
    return null;
  }
}
export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ color?: string | string[]; size?: string | string[] }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const resolvedQuery = (await searchParams) || {};
  const requestedColor = safeDecodeParam(resolvedQuery.color);
  const requestedSize = safeDecodeParam(resolvedQuery.size);
  const product = await getProductBySlug(slug);

  if (!product) {
    return {
      title: "Product Not Found",
      robots: { index: false, follow: false },
    };
  }

  const variants: Array<{
    color?: string;
    size?: string;
    images?: string[];
    additionalPrice?: number;
    stock?: number;
    isAvailable?: boolean;
  }> = Array.isArray(product.variants) ? product.variants : [];

  const matchedVariant =
    variants.find((v) => {
      const colorOk = requestedColor
        ? (v.color || "").trim().toLowerCase() === requestedColor.toLowerCase()
        : true;
      const sizeOk = requestedSize
        ? (v.size || "").trim().toUpperCase() === requestedSize.toUpperCase()
        : true;
      return colorOk && sizeOk;
    }) ||
    (requestedColor
      ? variants.find((v) => (v.color || "").trim().toLowerCase() === requestedColor.toLowerCase())
      : undefined) ||
    variants[0];

  const activeColor = matchedVariant?.color?.trim() || requestedColor;
  const effectivePrice = computeEffectiveSellingPrice(
    product.basePrice,
    matchedVariant?.additionalPrice || 0,
    product.discount || 0
  );
  const variantAvailable =
    product.status === "ACTIVE" &&
    (!matchedVariant ||
      (matchedVariant.isAvailable !== false &&
        (matchedVariant.stock === undefined || matchedVariant.stock > 0)));

  const cleanDesc = (product.seo?.description || product.description || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);

  const rawTitle = product.seo?.title || product.name;
  const cleanTitle =
    rawTitle.replace(/\s*[-|—•]\s*(?:Samrat\s+Fashion|Virasat\s+Club).*$/i, "").trim() || product.name;
  const fullTitle = `${cleanTitle} | Virasat Club`;
  const description =
    cleanDesc ||
    `Buy ${product.name} at Virasat Club India. ${product.categoryId?.name ? `${product.categoryId.name} crafted ` : "Crafted "}for festive and formal occasions with Pan-India shipping and secure Razorpay checkout.`;

  const rawPrimaryImage =
    (matchedVariant?.images && matchedVariant.images.length > 0 ? matchedVariant.images[0] : null) ||
    product.images?.[0] ||
    `${SITE_URL}/og-image.jpg`;
  const primaryImage = translateCloudinaryUrlToR2(rawPrimaryImage);
  const canonicalPath = `/shop/${product.slug}`;

  return {
    title: cleanTitle,
    description,
    alternates: {
      canonical: canonicalPath,
    },
    openGraph: {
      title: fullTitle,
      description,
      url: canonicalPath,
      type: "article",
      images: [
        {
          url: primaryImage,
          width: 1000,
          height: 1250,
          alt: buildProductImageAlt({
            productName: product.name,
            brand: product.brand,
            color: activeColor,
          }),
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: fullTitle,
      description,
      images: [primaryImage],
    },
    other: {
      ...GEO_METADATA_OTHER,
      "product:price:amount": String(effectivePrice),
      "product:price:currency": "INR",
      "product:availability": variantAvailable ? "in stock" : "out of stock",
    },
  };
}


export default async function ProductPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ color?: string | string[]; size?: string | string[] }>;
}) {
  const [resolvedParams, resolvedQuery] = await Promise.all([
    params,
    searchParams ?? Promise.resolve({} as { color?: string | string[]; size?: string | string[] }),
  ]);

  const initialSelectedColor = safeDecodeParam(resolvedQuery.color);
  const initialSelectedSize = safeDecodeParam(resolvedQuery.size);

  const [product, recData] = await Promise.all([
    getProductBySlug(resolvedParams.slug),
    getRecommendations(resolvedParams.slug),
  ]);

  if (!product) {
    notFound();
  }

  return (
    <main id="main-content" tabIndex={-1} className="flex-grow w-full max-w-container-max mx-auto px-margin-mobile md:px-margin-desktop pt-4 sm:pt-6 md:pt-8 pb-0 outline-none">
      <PDPClient
        product={product}
        initialSelectedColor={initialSelectedColor}
        initialSelectedSize={initialSelectedSize}
        initialRecommendations={recData?.recommendations || []}
        initialRecommendationTitle={recData?.pairingTitle}
      />
    </main>
  );
}
