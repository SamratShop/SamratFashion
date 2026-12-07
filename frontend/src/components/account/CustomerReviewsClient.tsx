"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { compressImageFile } from "@/lib/imageUtils";
import { useAuthStore } from "@/store/useAuthStore";
import { SignInRequiredState } from "@/components/auth/SignInRequiredState";
import { AccountNav } from "@/components/account/AccountNav";
import { Star, Edit3, X, FileText, Upload, Loader2 } from "lucide-react";

interface ReviewedItem {
  _id: string;
  rating: number;
  title?: string;
  body: string;
  photos: string[];
  status: string;
  createdAt: string;
  productId?: {
    _id: string;
    name: string;
    images: string[];
    slug: string;
  };
}

interface UnreviewedItem {
  orderId: string;
  orderNumber: string;
  orderItemId: string;
  productId: string;
  productName: string;
  productImage: string;
  deliveredAt: string;
}

export default function CustomerReviewsClient() {
  const { isAuthenticated, isLoading: authLoading } = useAuthStore();

  const [activeTab, setActiveTab] = useState<"TO_REVIEW" | "REVIEWED">("TO_REVIEW");
  const [reviews, setReviews] = useState<ReviewedItem[]>([]);
  const [unreviewedItems, setUnreviewedItems] = useState<UnreviewedItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Modal Review Composer State
  const [selectedItem, setSelectedItem] = useState<UnreviewedItem | null>(null);
  const [rating, setRating] = useState(5);
  const [hoverRating, setHoverRating] = useState(0);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [photos, setPhotos] = useState<string[]>([]);
  const [isUploadingPhotos, setIsUploadingPhotos] = useState(false);
  const [photoUploadError, setPhotoUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [toast, setToast] = useState<{ text: string; type: "success" | "error" } | null>(null);

  // Fetch Customer Reviews
  useEffect(() => {
    if (authLoading || !isAuthenticated) return;
    async function fetchReviews() {
      setIsLoading(true);
      setError(null);
      try {
        const res = await api.get("/reviews/my-reviews");
        if (res.data?.success) {
          setReviews(res.data.data.reviews || []);
          setUnreviewedItems(res.data.data.unreviewedItems || []);
        }
      } catch (err: any) {
        setError(err.response?.data?.message || "Failed to load reviews.");
      } finally {
        setIsLoading(false);
      }
    }
    fetchReviews();
  }, [authLoading, isAuthenticated]);

  const handlePhotoFilesChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(e.target.files || []);
    e.target.value = "";
    if (selected.length === 0) return;

    const remainingSlots = 4 - photos.length;
    if (remainingSlots <= 0) {
      setPhotoUploadError("You can attach up to 4 photos per review.");
      return;
    }

    const filesToUpload = selected.slice(0, remainingSlots);
    setPhotoUploadError(null);
    setIsUploadingPhotos(true);

    try {
      const uploadedUrls: string[] = [];
      for (const rawFile of filesToUpload) {
        if (!["image/jpeg", "image/png", "image/webp"].includes(rawFile.type)) {
          throw new Error("Only JPG, PNG, or WebP images are supported.");
        }
        const compressed = await compressImageFile(rawFile, {
          maxDimension: 1200,
          quality: 0.78,
        });
        const formData = new FormData();
        formData.append("file", compressed);
        formData.append("category", "review-photo");

        const res = await api.post("/upload/image", formData, {
          headers: { "Content-Type": "multipart/form-data" },
          timeout: 120000,
        });

        if (res.data?.success && res.data.data?.url) {
          uploadedUrls.push(res.data.data.url);
        } else {
          throw new Error(res.data?.message || "Failed to upload photo.");
        }
      }
      if (uploadedUrls.length > 0) {
        setPhotos((prev) => [...prev, ...uploadedUrls].slice(0, 4));
      }
    } catch (err: any) {
      setPhotoUploadError(
        err?.response?.data?.message || err?.message || "Failed to upload photo."
      );
    } finally {
      setIsUploadingPhotos(false);
    }
  };

  const handleRemovePhoto = (idx: number) => {
    setPhotos(photos.filter((_, i) => i !== idx));
  };

  // Submit Review
  const handleSubmitReview = async () => {
    if (!selectedItem || !body.trim() || body.trim().length < 10) return;
    setIsSubmitting(true);
    setToast(null);

    try {
      const res = await api.post("/reviews", {
        productId: selectedItem.productId,
        orderId: selectedItem.orderId,
        orderItemId: selectedItem.orderItemId,
        rating,
        title: title.trim() || undefined,
        body: body.trim(),
        photos,
      });

      if (res.data?.success) {
        setUnreviewedItems((prev) =>
          prev.filter(
            (item) =>
              !(item.orderId === selectedItem.orderId && item.orderItemId === selectedItem.orderItemId)
          )
        );
        setReviews([res.data.data, ...reviews]);
        setSelectedItem(null);
        setRating(5);
        setTitle("");
        setBody("");
        setPhotos([]);
        setToast({ text: "Thank you! Your review has been submitted for moderation.", type: "success" });
      }
    } catch (err: any) {
      setToast({ text: err.response?.data?.message || "Failed to submit review.", type: "error" });
    } finally {
      setIsSubmitting(false);
    }
  };

  if (authLoading) {
    return (
      <div className="w-full max-w-5xl mx-auto flex flex-col pb-8 sm:pb-12 lg:pb-8 animate-pulse">
        <AccountNav currentTab="reviews" />
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4 mb-6 sm:mb-8 pb-6 border-b border-outline-variant/40">
          <div>
            <div className="flex items-center gap-3 mb-1.5 flex-wrap min-h-[36px]">
              <h1 className="font-headline-lg text-2xl sm:text-3xl lg:text-4xl font-bold text-on-surface uppercase tracking-tight">
                MY REVIEWS
              </h1>
              <div className="h-5 w-20 bg-surface-container rounded-md" />
            </div>
            <p className="font-body-md text-xs sm:text-sm text-on-surface-variant max-w-xl leading-relaxed">
              Share your thoughts on delivered pieces and help other customers find their perfect fit.
            </p>
          </div>
        </div>
        <div className="flex gap-4 sm:gap-8 mb-8 border-b border-outline-variant/30">
          <div className="pb-3 h-8 w-24 bg-surface-container rounded" />
          <div className="pb-3 h-8 w-24 bg-surface-container rounded" />
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 min-h-[220px]">
          {[1, 2].map((i) => (
            <div
              key={i}
              className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-6 min-h-[180px] flex items-center gap-4"
            >
              <div className="w-24 h-24 rounded-xl bg-surface-container shrink-0" />
              <div className="space-y-3 flex-1">
                <div className="h-5 w-3/4 bg-surface-container rounded" />
                <div className="h-4 w-1/2 bg-surface-container-low rounded" />
                <div className="h-4 w-1/3 bg-surface-container-low rounded" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <SignInRequiredState context="reviews" redirectPath="/account/reviews" />;
  }

  return (
    <div className="w-full max-w-5xl mx-auto flex flex-col pb-8 sm:pb-12 lg:pb-8">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed top-20 right-6 z-50 px-6 py-4 rounded-lg shadow-xl text-white font-medium transition-all ${
            toast.type === "success" ? "bg-emerald-600" : "bg-red-600"
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Account Navigation & Breadcrumbs */}
      <AccountNav currentTab="reviews" activeCount={reviews.length} />

      {/* Header Section */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4 mb-6 sm:mb-8 pb-6 border-b border-outline-variant/40">
        <div>
          <div className="flex items-center gap-3 mb-1.5 flex-wrap min-h-[36px]">
            <h1 className="font-headline-lg text-2xl sm:text-3xl lg:text-4xl font-bold text-on-surface uppercase tracking-tight">
              MY REVIEWS
            </h1>
            <span className="inline-flex items-center min-h-[22px]">
              {isLoading ? (
                <span className="h-5 w-20 bg-surface-container rounded-md inline-block animate-pulse" />
              ) : reviews.length > 0 ? (
                <span className="bg-surface-container-high text-on-surface font-sans text-xs font-bold uppercase px-2.5 py-0.5 rounded-md tabular-nums">
                  {reviews.length} {reviews.length === 1 ? "Review" : "Reviews"}
                </span>
              ) : null}
            </span>
          </div>
          <p className="font-body-md text-xs sm:text-sm text-on-surface-variant max-w-xl leading-relaxed">
            Share your thoughts on delivered pieces and help other customers find their perfect fit.
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-4 sm:gap-8 mb-8 border-b border-outline-variant/30">
        <button
          onClick={() => setActiveTab("TO_REVIEW")}
          className={`pb-3 font-sans text-xs sm:text-sm uppercase tracking-wider transition-all font-bold flex items-center gap-2 cursor-pointer ${
            activeTab === "TO_REVIEW" ? "text-on-surface border-b-2 border-on-surface" : "text-on-surface-variant hover:text-on-surface"
          }`}
        >
          <span>To Review</span>
          {unreviewedItems.length > 0 && (
            <span className="bg-on-surface text-white rounded-full px-2 py-0.5 text-xs font-sans tabular-nums">
              {unreviewedItems.length}
            </span>
          )}
        </button>
        <button
          onClick={() => setActiveTab("REVIEWED")}
          className={`pb-3 font-sans text-xs sm:text-sm uppercase tracking-wider transition-all font-bold flex items-center gap-2 cursor-pointer ${
            activeTab === "REVIEWED" ? "text-on-surface border-b-2 border-on-surface" : "text-on-surface-variant hover:text-on-surface"
          }`}
        >
          <span>Reviewed</span>
          {reviews.length > 0 && (
            <span className="bg-surface-container-high text-on-surface rounded-full px-2 py-0.5 text-xs font-sans tabular-nums">
              {reviews.length}
            </span>
          )}
        </button>
      </div>

      {isLoading && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 min-h-[220px] animate-pulse">
          {[1, 2].map((i) => (
            <div
              key={i}
              className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-6 min-h-[180px] flex items-center gap-4"
            >
              <div className="w-24 h-24 rounded-xl bg-surface-container shrink-0" />
              <div className="space-y-3 flex-1">
                <div className="h-5 w-3/4 bg-surface-container rounded" />
                <div className="h-4 w-1/2 bg-surface-container-low rounded" />
                <div className="h-4 w-1/3 bg-surface-container-low rounded" />
              </div>
            </div>
          ))}
        </div>
      )}

      {error && (
        <div className="p-4 bg-error-container text-on-error-container rounded-xl text-center font-bold mb-6">{error}</div>
      )}

      {/* Unreviewed Products Grid (To Review Tab) */}
      {!isLoading && !error && activeTab === "TO_REVIEW" && (
        <div>
          {unreviewedItems.length === 0 ? (
            <div className="text-center py-12 px-6 bg-surface-container-lowest border border-outline-variant/40 rounded-2xl max-w-lg mx-auto shadow-xs space-y-4">
              <div className="w-16 h-16 rounded-2xl bg-surface-container-low text-on-surface-variant flex items-center justify-center mx-auto border border-outline-variant/40">
                <FileText className="w-8 h-8 text-on-surface-variant stroke-[1.5]" />
              </div>
              <div>
                <h2 className="font-headline-sm text-lg font-bold text-on-surface uppercase tracking-tight">
                  No Pending Items To Review
                </h2>
                <p className="text-xs sm:text-sm text-on-surface-variant mt-1.5 max-w-sm mx-auto leading-relaxed">
                  Items from your delivered orders will automatically appear here once delivered.
                </p>
              </div>
              <div className="pt-2">
                <Link
                  href="/account/orders"
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-brand text-white font-sans text-xs uppercase tracking-wider font-bold rounded-lg hover:bg-brand-hover transition-colors shadow-xs"
                >
                  View Your Orders
                </Link>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {unreviewedItems.map((item) => (
                <div
                  key={`${item.orderId}_${item.orderItemId}`}
                  className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl overflow-hidden shadow-sm flex flex-col sm:flex-row hover:shadow-md transition-shadow"
                >
                  <div className="w-full sm:w-44 aspect-square bg-surface-container-low relative flex-shrink-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={item.productImage || "https://images.unsplash.com/photo-1521572267360-ee0c2909d518?w=500"} alt={item.productName} className="w-full h-full object-cover" />
                  </div>
                  <div className="p-6 flex flex-col justify-between flex-1">
                    <div>
                      <h3 className="font-bold text-lg text-on-surface mb-1">{item.productName}</h3>
                      <p className="text-xs text-on-surface-variant font-sans mb-4">
                        Order #{item.orderNumber} • Delivered
                      </p>
                    </div>
                    <button
                      onClick={() => setSelectedItem(item)}
                      className="w-full py-3 bg-brand text-white font-sans text-xs uppercase font-bold rounded-xl hover:bg-brand-hover transition-colors flex items-center justify-center gap-2"
                    >
                      <Edit3 className="w-4 h-4" />
                      <span>Write a Review</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Reviewed List (Reviewed Tab) */}
      {!isLoading && !error && activeTab === "REVIEWED" && (
        <div>
          {reviews.length === 0 ? (
            <div className="text-center py-12 px-6 bg-surface-container-lowest border border-outline-variant/40 rounded-2xl max-w-lg mx-auto shadow-xs space-y-4">
              <div className="w-16 h-16 rounded-2xl bg-surface-container-low text-on-surface-variant flex items-center justify-center mx-auto border border-outline-variant/40">
                <Star className="w-8 h-8 text-on-surface-variant stroke-[1.5]" />
              </div>
              <div>
                <h2 className="font-headline-sm text-lg font-bold text-on-surface uppercase tracking-tight">
                  No Reviews Written Yet
                </h2>
                <p className="text-xs sm:text-sm text-on-surface-variant mt-1.5 max-w-sm mx-auto leading-relaxed">
                  Share feedback on your delivered pieces to help other shoppers find their ideal fit.
                </p>
              </div>
              <div className="pt-2">
                <Link
                  href="/shop"
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-brand text-white font-sans text-xs uppercase tracking-wider font-bold rounded-lg hover:bg-brand-hover transition-colors shadow-xs"
                >
                  Explore Collection
                </Link>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-6">
              {reviews.map((rev) => (
              <div key={rev._id} className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-6 shadow-sm flex flex-col gap-3">
                <div className="flex justify-between items-start">
                  <div>
                    <h3 className="font-bold text-base text-on-surface">{rev.productId?.name || "Product"}</h3>
                    <div className="flex items-center gap-1 mt-1">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <Star
                          key={star}
                          className={`w-3.5 h-3.5 ${star <= rev.rating ? "fill-amber-400 text-amber-500" : "text-outline-variant"}`}
                        />
                      ))}
                      <span className="text-xs text-on-surface-variant font-sans ml-2">
                        {new Date(rev.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                  <span
                    className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider ${
                      rev.status === "APPROVED"
                        ? "bg-emerald-100 text-emerald-800"
                        : rev.status === "REJECTED"
                        ? "bg-red-100 text-red-800"
                        : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {rev.status}
                  </span>
                </div>

                {rev.title && <h4 className="font-bold text-sm text-on-surface mt-1">{rev.title}</h4>}
                <p className="text-sm text-on-surface-variant">{rev.body}</p>

                {/* Photos */}
                {rev.photos && rev.photos.length > 0 && (
                  <div className="flex gap-3 mt-2">
                    {rev.photos.map((photo, i) => (
                      <div key={i} className="w-16 h-16 rounded-lg overflow-hidden border border-outline-variant">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={photo} alt="Review attachment" className="w-full h-full object-cover" />
                      </div>
                    ))}
                  </div>
                )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Review Composer Modal (Stitch Screen Match) */}
      {selectedItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-on-background/50 backdrop-blur-sm">
          <div className="bg-surface-container-lowest w-full max-w-lg rounded-2xl shadow-2xl border border-outline-variant/20 overflow-hidden flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-outline-variant/10 flex justify-between items-center bg-surface-container-low">
              <div>
                <h2 className="font-bold text-lg text-on-surface">Review Your Purchase</h2>
                <p className="text-xs text-on-surface-variant font-sans">{selectedItem.productName}</p>
              </div>
              <button onClick={() => setSelectedItem(null)} className="p-2 hover:bg-surface-container rounded-full text-on-surface-variant">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-6 flex-1">
              {/* Star Selector */}
              <div className="flex flex-col items-center py-2">
                <p className="text-sm font-bold text-on-surface mb-2">How would you rate this product?</p>
                <div className="flex gap-2">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      onMouseEnter={() => setHoverRating(star)}
                      onMouseLeave={() => setHoverRating(0)}
                      onClick={() => setRating(star)}
                      className="p-1 hover:scale-110 transition-transform"
                    >
                      <Star
                        className={`w-7 h-7 ${
                          (hoverRating || rating) >= star
                            ? "fill-amber-400 text-amber-500"
                            : "text-outline-variant"
                        }`}
                      />
                    </button>
                  ))}
                </div>
              </div>

              {/* Title & Body */}
              <div>
                <label className="block text-xs font-sans uppercase text-on-surface mb-1">Headline / Summary (Optional)</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full bg-surface-container-low border border-outline-variant rounded-xl p-3 text-sm focus:outline-none focus:border-primary"
                  placeholder="e.g. Amazing fit & high-quality heavyweight cotton!"
                />
              </div>

              <div>
                <label className="block text-xs font-sans uppercase text-on-surface mb-1">Detailed Review (Min 10 chars)</label>
                <textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={4}
                  className="w-full bg-surface-container-low border border-outline-variant rounded-xl p-3 text-sm focus:outline-none focus:border-primary resize-none"
                  placeholder="Tell other buyers about fit, fabric quality, color accuracy, and overall experience..."
                />
              </div>

              {/* Photo Attachments (Optional) */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-sans uppercase text-on-surface">
                    Upload Photos <span className="normal-case text-on-surface-variant font-normal">(Optional · Max 4)</span>
                  </label>
                  <span className="text-xs text-on-surface-variant">{photos.length}/4</span>
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  onChange={handlePhotoFilesChange}
                  className="hidden"
                />

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={photos.length >= 4 || isUploadingPhotos}
                  className="w-full py-3 px-4 border border-dashed border-outline-variant rounded-xl bg-surface-container-low hover:bg-surface-container transition-colors flex items-center justify-center gap-2 text-xs font-sans font-semibold text-on-surface disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isUploadingPhotos ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Compressing &amp; uploading…</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4 text-on-surface-variant" />
                      <span>{photos.length >= 4 ? "Maximum 4 photos attached" : "Choose photos from device"}</span>
                    </>
                  )}
                </button>
                <p className="text-xs text-on-surface-variant mt-1.5">
                  JPG, PNG, or WebP. Photos are automatically compressed before upload.
                </p>

                {photoUploadError && (
                  <p className="text-xs text-red-600 mt-1.5">{photoUploadError}</p>
                )}

                {photos.length > 0 && (
                  <div className="flex flex-wrap gap-3 mt-3">
                    {photos.map((url, i) => (
                      <div key={i} className="w-16 h-16 rounded-lg border border-outline-variant overflow-hidden relative">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={url} alt={`Review photo ${i + 1}`} className="w-full h-full object-cover" />
                        <button
                          type="button"
                          onClick={() => handleRemovePhoto(i)}
                          className="absolute top-0.5 right-0.5 bg-red-600 text-white rounded-full p-0.5 cursor-pointer"
                          title="Remove photo"
                          aria-label="Remove photo"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="p-6 border-t border-outline-variant/10 bg-surface-container-low flex justify-end gap-3">
              <button
                type="button"
                onClick={() => {
                  setSelectedItem(null);
                  setPhotoUploadError(null);
                }}
                className="px-5 py-2.5 border border-outline-variant font-sans text-xs font-bold rounded-xl text-on-surface-variant hover:bg-surface-container transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSubmitReview}
                disabled={isSubmitting || isUploadingPhotos || body.trim().length < 10}
                className="px-6 py-2.5 bg-primary text-on-primary font-sans text-xs font-bold rounded-xl hover:bg-primary-container transition-colors shadow-md disabled:opacity-50"
              >
                {isSubmitting ? "Submitting..." : "Submit Review"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
