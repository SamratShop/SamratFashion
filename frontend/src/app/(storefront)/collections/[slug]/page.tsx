import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getActiveCategories, getCategoryBySlug, filterStorefrontCategories } from "@/lib/catalog";
import { serverFetch } from "@/lib/serverApi";
import { ShopProductGrid } from "@/components/catalog/ShopProductGrid";
import type { ProductCardProps } from "@/components/catalog/ProductCard";
import {
  SITE_URL,
  getBreadcrumbJsonLd,
  getCollectionPageJsonLd,
  getFaqPageJsonLd,
  getCategoryFaqs,
} from "@/lib/seo";
import { JsonLd } from "@/components/seo/JsonLd";

export const revalidate = 60;

interface ProductsApiResponse {
  success?: boolean;
  data?: {
    items?: Array<ProductCardProps & { variants?: Array<Record<string, unknown>> }>;
    total?: number;
  };
}

export async function generateStaticParams() {
  try {
    const categories = filterStorefrontCategories(await getActiveCategories());
    return categories
      .filter((c) => Boolean(c.slug))
      .map((c) => ({ slug: c.slug }));
  } catch {
    return [];
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const category = await getCategoryBySlug(slug);
  if (!category) {
    return {
      title: "Collection Not Found",
      robots: { index: false, follow: false },
    };
  }

  const title = category.seo?.title?.trim() || `${category.name} Collection`;
  const description =
    category.seo?.description?.trim() ||
    category.description?.trim() ||
    `Shop ${category.name} online at Virasat Club India. Explore tailored menswear with Pan-India delivery and secure Razorpay checkout.`;
  const canonicalPath = `/collections/${category.slug}`;

  return {
    title,
    description: description.slice(0, 160),
    alternates: {
      canonical: canonicalPath,
    },
    openGraph: {
      title: `${title} | Virasat Club`,
      description: description.slice(0, 160),
      url: canonicalPath,
      type: "website",
      ...(category.image ? { images: [{ url: category.image, alt: category.name }] } : {}),
    },
  };
}

export default async function CollectionPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const [category, allCategories, productsRes] = await Promise.all([
    getCategoryBySlug(slug),
    getActiveCategories(),
    serverFetch<ProductsApiResponse>("/catalog/products", {
      params: { category: slug, limit: 48 },
      revalidate: 60,
      tags: ["catalog"],
    }),
  ]);

  if (!category) {
    notFound();
  }

  const rawProducts = productsRes?.data?.items || [];
  const total = typeof productsRes?.data?.total === "number" ? productsRes.data.total : rawProducts.length;
  const siblingCategories = filterStorefrontCategories(allCategories || []).filter(
    (c) => c.slug !== category.slug
  );

  const products: ProductCardProps[] = rawProducts.map((p) => ({
    ...p,
    productId: p._id,
    cardKey: p._id,
    variants: Array.isArray(p.variants)
      ? p.variants
          .filter((v): v is { color: string; hexCode?: string; additionalPrice?: number; stock?: number; isAvailable?: boolean } =>
            typeof v.color === "string" && v.color.trim().length > 0
          )
      : [],
  }));

  const canonicalPath = `/collections/${category.slug}`;
  const description =
    category.description?.trim() ||
    `Explore our ${category.name} collection crafted for modern Indian menswear wardrobes.`;
  const faqs = getCategoryFaqs(category.slug);

  const itemListJsonLd = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: `${category.name} Collection`,
    numberOfItems: products.length,
    itemListElement: products.map((p, index) => ({
      "@type": "ListItem",
      position: index + 1,
      url: `${SITE_URL}/shop/${p.slug}`,
      name: p.name,
    })),
  };

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex-grow w-full max-w-container-max mx-auto px-margin-mobile md:px-margin-desktop pt-6 pb-16 outline-none space-y-8"
    >
      <JsonLd
        id="collection-breadcrumbs-jsonld"
        data={getBreadcrumbJsonLd([
          { name: "Home", url: "/" },
          { name: "Shop", url: "/shop" },
          { name: category.name, url: canonicalPath },
        ])}
      />
      <JsonLd
        id="collection-page-jsonld"
        data={getCollectionPageJsonLd(category.name, description, canonicalPath)}
      />
      <JsonLd id="collection-itemlist-jsonld" data={itemListJsonLd} />
      <JsonLd id="collection-faqs-jsonld" data={getFaqPageJsonLd(faqs)} />

      <nav aria-label="Breadcrumb" className="text-xs font-sans text-on-surface-variant flex items-center gap-2">
        <Link href="/" className="hover:text-on-surface transition-colors">
          Home
        </Link>
        <span>/</span>
        <Link href="/shop" className="hover:text-on-surface transition-colors">
          Shop
        </Link>
        <span>/</span>
        <span className="text-on-surface font-semibold">{category.name}</span>
      </nav>

      <header className="space-y-3 border-b border-outline-variant/30 pb-6">
        <h1 className="font-headline-lg text-3xl sm:text-4xl font-semibold text-on-surface tracking-tight">
          {category.name}
        </h1>
        <p className="font-body-md text-sm sm:text-base text-on-surface-variant max-w-2xl leading-relaxed">
          {description}
        </p>
        {siblingCategories.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <span className="text-xs font-sans uppercase tracking-wider text-on-surface-variant font-semibold mr-1">
              Explore Collections:
            </span>
            {siblingCategories.slice(0, 6).map((cat) => (
              <Link
                key={cat._id}
                href={`/collections/${cat.slug}`}
                className="text-xs font-sans px-3 py-1 rounded-full border border-outline-variant/60 hover:border-on-surface text-on-surface transition-colors"
              >
                {cat.name}
              </Link>
            ))}
          </div>
        )}
      </header>

      <ShopProductGrid products={products} total={total} />
    </main>
  );
}
