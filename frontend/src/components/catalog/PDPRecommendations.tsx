import Link from "next/link";
import { Sparkles, ArrowRight } from "lucide-react";
import { ProductCard, ProductCardProps } from "@/components/catalog/ProductCard";

interface PDPRecommendationsProps {
  recommendations: ProductCardProps[];
  recommendationTitle: string;
  productName: string;
}

export function PDPRecommendations({
  recommendations,
  recommendationTitle,
  productName,
}: PDPRecommendationsProps) {
  if (!recommendations || recommendations.length === 0) return null;

  const isCompactList = recommendations.length < 4;
  const mobileCarouselTrackClasses =
    "flex flex-nowrap overflow-x-auto snap-x snap-mandatory hide-scrollbar overscroll-x-contain scroll-px-4 -mx-4 px-4 py-1 gap-4";
  const desktopResetClasses =
    "sm:overflow-visible sm:snap-none sm:mx-0 sm:px-0 sm:py-0 sm:gap-6";

  return (
    <section
      aria-label="Complete The Look recommendations"
      className="max-w-container-max mx-auto w-full mt-8 sm:mt-12 pt-8 sm:pt-12 pb-0 border-t border-outline-variant/30"
    >
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4 mb-8">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <Sparkles className="w-4 h-4 text-primary" />
            <span className="font-mono text-xs uppercase tracking-wider font-bold text-primary">
              Curated Pairing
            </span>
          </div>
          <h2 className="font-headline-lg text-2xl sm:text-3xl font-bold text-on-surface uppercase tracking-tight">
            {recommendationTitle || "Complete The Look"}
          </h2>
          <p className="font-body-md text-xs sm:text-sm text-on-surface-variant max-w-xl mt-1">
            Handpicked garments engineered to complement the {productName}.
          </p>
        </div>

        <Link
          href="/shop"
          className="inline-flex items-center gap-2 font-mono text-xs uppercase font-bold text-on-surface-variant hover:text-brand hover:underline tracking-wider"
        >
          <span>Explore Entire Catalog</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      {/* Product Cards Grid (horizontal scroll on mobile, wrap/grid on sm+) */}
      <div
        className={`${mobileCarouselTrackClasses} ${desktopResetClasses} ${
          isCompactList
            ? "sm:flex-wrap sm:justify-center"
            : "sm:grid sm:grid-cols-3 lg:grid-cols-4"
        }`}
      >
        {recommendations.map((recProduct) => (
          <div
            key={recProduct._id}
            className={`w-[78vw] max-w-[280px] shrink-0 snap-start sm:shrink ${
              isCompactList
                ? "sm:w-full sm:max-w-[300px]"
                : "sm:w-auto sm:max-w-none"
            }`}
          >
            <ProductCard
              _id={recProduct._id}
              slug={recProduct.slug}
              name={recProduct.name}
              images={recProduct.images}
              basePrice={recProduct.basePrice}
              mrp={recProduct.mrp}
              discount={recProduct.discount}
              averageRating={recProduct.averageRating}
              reviewCount={recProduct.reviewCount}
              isNewArrival={recProduct.isNewArrival}
              isBestSeller={recProduct.isBestSeller}
              freeDelivery={recProduct.freeDelivery}
              tags={recProduct.tags}
              variants={recProduct.variants}
              autoRotateVariants
            />
          </div>
        ))}
      </div>
    </section>
  );
}

export default PDPRecommendations;

