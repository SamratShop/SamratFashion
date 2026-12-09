import React from "react";
import { getProductBySlug } from "./page";
import { getProductJsonLd, getBreadcrumbJsonLd, getFaqPageJsonLd, getProductFaqs } from "@/lib/seo";
import { getServerStoreSettings } from "@/lib/storeSettingsServer";
import { JsonLd } from "@/components/seo/JsonLd";

export default async function ProductLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const [product, storeSettings] = await Promise.all([
    getProductBySlug(slug),
    getServerStoreSettings(),
  ]);

  if (!product) {
    return <>{children}</>;
  }

  const isAvailable =
    product.status === "ACTIVE" &&
    (Array.isArray(product.variants) && product.variants.length > 0
      ? product.variants.some(
          (v: { isAvailable?: boolean; stock?: number }) =>
            v.isAvailable !== false && (v.stock === undefined || v.stock > 0)
        )
      : product.isAvailable !== false);

  return (
    <>
      {children}
      <JsonLd
        id="product-jsonld"
        data={getProductJsonLd({
          productGroupId: product._id ? String(product._id) : product.slug,
          name: product.name,
          slug: product.slug,
          description: product.description,
          images: product.images,
          basePrice: product.basePrice,
          mrp: product.mrp,
          discount: product.discount,
          sku: product.variants?.[0]?.sku,
          brand: product.brand,
          material: product.material || product.fabric,
          pattern: product.pattern,
          gender: product.gender || product.categoryId?.defaultGender,
          ageGroup: product.ageGroup || product.categoryId?.defaultAgeGroup,
          condition: product.condition,
          categoryName: product.categoryId?.name,
          averageRating: product.averageRating,
          reviewCount: product.reviewCount,
          isAvailable,
          freeDelivery: product.freeDelivery,
          freeShippingThreshold: storeSettings.freeShippingThreshold,
          standardShippingFee: storeSettings.standardShippingFee,
          variants: product.variants,
        })}
      />
      <JsonLd
        id="product-breadcrumbs-jsonld"
        data={getBreadcrumbJsonLd([
          { name: "Home", url: "/" },
          { name: "Shop", url: "/shop" },
          ...(product.categoryId?.name
            ? [{ name: product.categoryId.name, url: `/collections/${product.categoryId.slug}` }]
            : []),
          { name: product.name, url: `/shop/${product.slug}` },
        ])}
      />
      <JsonLd
        id="product-faq-jsonld"
        data={getFaqPageJsonLd(getProductFaqs(product))}
      />
    </>
  );
}
