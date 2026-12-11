"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { translateCloudinaryUrlToR2 } from "@/lib/imageUtils";
import {
  Star,
  Camera,
  CheckCircle2,
  PenLine,
} from "lucide-react";
import { api } from "@/lib/api";

interface PublicReview {
  _id: string;
  rating: number;
  title?: string;
  body: string;
  photos: string[];
  isVerifiedPurchase: boolean;
  createdAt: string;
  userId?: {
    name: string;
  };
}

interface CustomerPhoto {
  url: string;
  rating: number;
  author: string;
  createdAt: string;
}

interface ReviewSummary {
  averageRating: number;
  totalReviews: number;
  histogram: Record<number, number>;
}

export default function ProductReviewsSection({
  productId,
  initialReviewCount = 0,
}: {
  productId: string;
  initialReviewCount?: number;
}) {
  const [reviews, setReviews] = useState<PublicReview[]>([]);
  const [summary, setSummary] = useState<ReviewSummary>({
    averageRating: 0,
    totalReviews: initialReviewCount,
    histogram: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
  });
  const [photos, setPhotos] = useState<CustomerPhoto[]>([]);
  const [isLoading, setIsLoading] = useState(initialReviewCount > 0);

  useEffect(() => {
    async function fetchReviews() {
      if (initialReviewCount > 0) {
        setIsLoading(true);
      }
      try {
        const res = await api.get(`/reviews/product/${productId}`);
        if (res.data?.success) {
          setReviews(res.data.data.reviews || []);
          setSummary(
            res.data.data.summary || {
              averageRating: 0,
              totalReviews: 0,
              histogram: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
            }
          );
          setPhotos(res.data.data.customerPhotos || []);
        }
      } catch (err) {
        console.error("Failed to load product reviews:", err);
      } finally {
        setIsLoading(false);
      }
    }
    if (productId) fetchReviews();
  }, [productId, initialReviewCount]);

  if (isLoading) {
    return (
      <section
        id="reviews"
        className="w-full mt-2 sm:mt-4 pt-8 sm:pt-12 border-t border-outline-variant/40 max-w-container-max mx-auto"
      >
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <span className="w-2 h-2 rounded-full bg-on-surface" />
              <span className="font-sans text-xs uppercase tracking-[0.08em] text-on-surface-variant font-bold">
                VERIFIED BUYER FEEDBACK
              </span>
            </div>
            <h2 className="font-headline-lg text-2xl sm:text-3xl font-semibold text-on-surface tracking-normal">
              Customer Reviews &amp; Ratings
            </h2>
            <p className="font-body-md text-xs sm:text-sm text-on-surface-variant max-w-xl mt-1">
              Real impressions on fabric drape, tailored silhouette, and sizing from verified patrons.
            </p>
          </div>
        </div>
        <div className="animate-pulse space-y-6 min-h-[420px]">
          <div className="h-44 bg-surface-container-low rounded-2xl w-full" />
          <div className="h-40 bg-surface-container-low rounded-2xl w-full" />
        </div>
      </section>
    );
  }

  const { averageRating, totalReviews, histogram } = summary;

  return (
    <section
      id="reviews"
      className="w-full mt-2 sm:mt-4 pt-8 sm:pt-12 border-t border-outline-variant/40 max-w-container-max mx-auto"
    >
      {/* Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <span className="w-2 h-2 rounded-full bg-on-surface" />
            <span className="font-sans text-xs uppercase tracking-[0.08em] text-on-surface-variant font-bold">
              VERIFIED BUYER FEEDBACK
            </span>
          </div>
          <h2 className="font-headline-lg text-2xl sm:text-3xl font-semibold text-on-surface tracking-normal">
            Customer Reviews &amp; Ratings
          </h2>
          <p className="font-body-md text-xs sm:text-sm text-on-surface-variant max-w-xl mt-1">
            Real impressions on fabric drape, tailored silhouette, and sizing from verified patrons.
          </p>
        </div>

        {totalReviews > 0 && (
          <Link
            href="/account/reviews"
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg border-2 border-on-surface bg-on-surface text-white font-sans text-xs uppercase font-bold tracking-wider hover:bg-secondary transition-colors shrink-0 shadow-xs"
          >
            <PenLine className="w-3.5 h-3.5" />
            <span>Write a Review</span>
          </Link>
        )}
      </div>

      {/* Summary Bento Header (When reviews exist) */}
      {totalReviews > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 md:gap-8 mb-10 bg-surface-container-lowest p-6 md:p-8 rounded-2xl border border-outline-variant/20 shadow-xs">
          {/* Left Rating Overview */}
          <div className="md:col-span-4 flex flex-col justify-center items-center text-center border-b md:border-b-0 md:border-r border-outline-variant/20 pb-6 md:pb-0 md:pr-6">
            <span className="font-display-lg text-5xl sm:text-6xl font-bold text-on-surface tracking-tight">
              {averageRating > 0 ? averageRating.toFixed(1) : "0.0"}
            </span>
            <div className="flex items-center gap-1 my-2.5">
              {[1, 2, 3, 4, 5].map((star) => (
                <Star
                  key={star}
                  className={`w-5 h-5 ${
                    star <= Math.round(averageRating)
                      ? "fill-amber-400 text-amber-400"
                      : "text-outline-variant"
                  }`}
                />
              ))}
            </div>
            <p className="font-body-sm text-xs sm:text-sm text-on-surface-variant font-medium">
              Based on {totalReviews} verified {totalReviews === 1 ? "review" : "reviews"}
            </p>
          </div>

          {/* Right Star Histogram */}
          <div className="md:col-span-8 flex flex-col justify-center gap-2.5">
            {[5, 4, 3, 2, 1].map((star) => {
              const count = histogram[star] || 0;
              const percentage = totalReviews > 0 ? Math.round((count / totalReviews) * 100) : 0;

              return (
                <div key={star} className="flex items-center gap-3 text-xs font-sans">
                  <span className="w-14 text-on-surface font-bold text-right">{star} Stars</span>
                  <div className="flex-1 h-2.5 bg-surface-container rounded-full overflow-hidden">
                    <div
                      className="h-full bg-amber-400 rounded-full transition-all duration-500"
                      style={{ width: `${percentage}%` }}
                    />
                  </div>
                  <span className="w-14 text-on-surface-variant text-right font-medium">
                    {count} ({percentage}%)
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Customer Photo Showcase Gallery */}
      {photos.length > 0 && (
        <div className="mb-10">
          <div className="flex items-center gap-2 mb-4">
            <Camera className="w-4 h-4 text-primary" />
            <h3 className="font-headline-sm text-base font-bold text-on-surface">
              Customer Photos ({photos.length})
            </h3>
          </div>
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-3">
            {photos.map((item, idx) => (
              <div
                key={idx}
                className="aspect-square rounded-xl overflow-hidden border border-outline-variant/30 group relative bg-surface-container-low cursor-pointer"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={translateCloudinaryUrlToR2(item.url)}
                  alt="Customer styling photo"
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/60 to-transparent opacity-0 group-hover:opacity-100 transition-opacity p-2 flex flex-col justify-end text-white text-xs font-sans">
                  <span className="font-bold truncate">{item.author}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Public Reviews List or Slim Empty State */}
      {reviews.length === 0 ? (
        <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-2xl p-6 sm:p-8 text-center shadow-xs">
          <div className="max-w-md mx-auto flex flex-col items-center gap-3">
            <div className="flex items-center gap-1 text-amber-400">
              {[1, 2, 3, 4, 5].map((s) => (
                <Star key={s} className="w-5 h-5 fill-amber-400/20 text-amber-400" />
              ))}
            </div>
            <h3 className="font-headline-sm text-base sm:text-lg font-bold text-on-surface">
              No reviews yet — Be the first to review this piece
            </h3>
            <Link
              href="/account/reviews"
              className="mt-1 inline-flex items-center gap-2 px-6 py-2.5 rounded-lg bg-on-surface hover:bg-secondary text-white font-sans text-xs uppercase font-bold tracking-wider transition-colors shadow-xs active:scale-95"
            >
              <PenLine className="w-3.5 h-3.5" />
              <span>Write a Review</span>
            </Link>
            <p className="text-xs font-sans text-on-surface-variant tracking-normal">
              Delivered purchase required for verified badge
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {reviews.map((rev) => (
            <div
              key={rev._id}
              className="bg-surface-container-lowest p-6 rounded-2xl border border-outline-variant/20 shadow-xs space-y-3"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-full bg-secondary text-white font-sans text-xs font-bold flex items-center justify-center uppercase">
                    {(rev.userId?.name || "V")[0]}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-on-surface text-sm">
                        {rev.userId?.name || "Verified Customer"}
                      </span>
                      {rev.isVerifiedPurchase && (
                        <span className="bg-emerald-50 text-emerald-800 border border-emerald-200/60 font-sans text-xs font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                          <span>Verified Purchase</span>
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <span className="text-xs text-on-surface-variant font-sans">
                  {new Date(rev.createdAt).toLocaleDateString("en-IN", {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                  })}
                </span>
              </div>

              <div className="flex items-center gap-1">
                {[1, 2, 3, 4, 5].map((star) => (
                  <Star
                    key={star}
                    className={`w-3.5 h-3.5 ${
                      star <= rev.rating
                        ? "fill-amber-400 text-amber-400"
                        : "text-outline-variant"
                    }`}
                  />
                ))}
              </div>

              {rev.title && (
                <h4 className="font-bold text-sm sm:text-base text-on-surface">
                  {rev.title}
                </h4>
              )}
              <p className="text-xs sm:text-sm text-on-surface-variant leading-relaxed">
                {rev.body}
              </p>

              {rev.photos && rev.photos.length > 0 && (
                <div className="flex flex-wrap gap-2.5 pt-1">
                  {rev.photos.map((p, i) => (
                    <div
                      key={i}
                      className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden border border-outline-variant/40 bg-surface-container-low"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={translateCloudinaryUrlToR2(p)} alt="Customer styling photo" className="w-full h-full object-cover" />
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
