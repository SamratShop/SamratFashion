"use client";

import { useState, useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";

type CouponScopeType = "ALL" | "CATEGORY" | "SUBCATEGORY" | "PRODUCT";

interface CategoryOption {
  _id: string;
  name: string;
  slug: string;
  parentCategory?: { _id: string; name: string; slug: string } | string | null;
}

interface ProductOption {
  _id: string;
  name: string;
  slug?: string;
  basePrice?: number;
}

export default function CouponForm({ couponId }: { couponId?: string }) {
  const router = useRouter();
  const isEditing = !!couponId;

  const [formData, setFormData] = useState({
    code: "",
    description: "",
    discountType: "PERCENTAGE",
    discountValue: 10,
    minOrderValue: 0,
    maxDiscountAmount: 0,
    startsAt: "",
    expiresAt: "",
    usageLimit: 0,
    perUserUsageLimit: 1,
    status: "ACTIVE",
    applicableCategoryIds: [] as string[],
    applicableProductIds: [] as string[],
    influencerIdentifier: "",
    influencerRewardType: "PERCENTAGE",
    influencerRewardValue: 0,
  });

  const [scopeType, setScopeType] = useState<CouponScopeType>("ALL");
  const [scopeSearch, setScopeSearch] = useState("");
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [categoriesLoading, setCategoriesLoading] = useState(false);
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productLabelMap, setProductLabelMap] = useState<Record<string, ProductOption>>({});

  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  interface InfluencerCandidate {
    _id: string;
    name: string;
    email?: string;
    phone?: string;
  }
  const [influencerResults, setInfluencerResults] = useState<InfluencerCandidate[]>([]);
  const [influencerSearching, setInfluencerSearching] = useState(false);
  const [influencerDropdownOpen, setInfluencerDropdownOpen] = useState(false);
  const [matchedInfluencer, setMatchedInfluencer] = useState<InfluencerCandidate | null>(null);

  useEffect(() => {
    if (!couponId) {
      api
        .get("/store-settings")
        .then((res) => {
          const data = res.data?.data;
          if (data) {
            setFormData((prev) => ({
              ...prev,
              influencerRewardType:
                data.defaultInfluencerRewardType === "FIXED" ? "FIXED" : "PERCENTAGE",
              influencerRewardValue:
                typeof data.defaultInfluencerRewardValue === "number"
                  ? data.defaultInfluencerRewardValue
                  : prev.influencerRewardValue,
            }));
          }
        })
        .catch(() => {});
      return;
    }
    if (couponId) {
      const fetchCoupon = async () => {
        try {
          const res = await api.get(`/admin/coupons/${couponId}`);
          const c = res.data.data;
          const prodList = Array.isArray(c.applicableProductIds) ? c.applicableProductIds : [];
          const catList = Array.isArray(c.applicableCategoryIds) ? c.applicableCategoryIds : [];

          const prodIds: string[] = prodList
            .map((p: any) => (typeof p === "object" && p !== null ? String(p._id) : String(p)))
            .filter(Boolean);
          const catIds: string[] = catList
            .map((cat: any) => (typeof cat === "object" && cat !== null ? String(cat._id) : String(cat)))
            .filter(Boolean);

          if (prodList.length > 0) {
            setProductLabelMap((prev) => {
              const next = { ...prev };
              for (const p of prodList) {
                if (typeof p === "object" && p !== null && p._id) {
                  next[String(p._id)] = {
                    _id: String(p._id),
                    name: p.name || String(p._id),
                    slug: p.slug,
                    basePrice: typeof p.basePrice === "number" ? p.basePrice : next[String(p._id)]?.basePrice,
                  };
                }
              }
              return next;
            });
          }

          let derivedScope: CouponScopeType = "ALL";
          if (prodIds.length > 0) {
            derivedScope = "PRODUCT";
          } else if (catIds.length > 0) {
            const hasParent = catList.some((cat: any) => Boolean(cat && typeof cat === "object" && cat.parentCategory));
            derivedScope = hasParent ? "SUBCATEGORY" : "CATEGORY";
          }
          setScopeType(derivedScope);

          setFormData({
            code: c.code || "",
            description: c.description || "",
            discountType: c.discountType || "PERCENTAGE",
            discountValue: c.discountValue || 0,
            minOrderValue: c.minOrderValue || 0,
            maxDiscountAmount: c.maxDiscountAmount || 0,
            startsAt: c.startsAt ? new Date(c.startsAt).toISOString().slice(0, 16) : "",
            expiresAt: c.expiresAt ? new Date(c.expiresAt).toISOString().slice(0, 16) : "",
            usageLimit: c.usageLimit || 0,
            perUserUsageLimit: c.perUserUsageLimit || 1,
            status: c.status || "ACTIVE",
            applicableCategoryIds: catIds,
            applicableProductIds: prodIds,
            influencerIdentifier: c.influencerUserId?.email || c.influencerUserId?.phone || "",
            influencerRewardType: c.influencerRewardType || "PERCENTAGE",
            influencerRewardValue: c.influencerRewardValue || 0,
          });
        } catch (err) {
          setError("Failed to load coupon details");
        }
      };
      fetchCoupon();
    }
  }, [couponId]);

  useEffect(() => {
    if (scopeType !== "CATEGORY" && scopeType !== "SUBCATEGORY") return;
    if (categories.length > 0) return;

    let cancelled = false;
    setCategoriesLoading(true);
    api
      .get("/admin/categories")
      .then((res) => {
        if (cancelled) return;
        const list: CategoryOption[] = Array.isArray(res.data?.data) ? res.data.data : [];
        setCategories(list);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setCategoriesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [scopeType, categories.length]);

  useEffect(() => {
    if (scopeType !== "PRODUCT") return;

    let cancelled = false;
    setProductsLoading(true);
    const timer = setTimeout(async () => {
      try {
        const params: Record<string, string | number> = { limit: 100 };
        if (scopeSearch.trim()) params.search = scopeSearch.trim();
        const res = await api.get("/admin/products", { params });
        if (cancelled) return;
        const items: ProductOption[] = Array.isArray(res.data?.data?.items) ? res.data.data.items : [];
        setProducts(items);
        setProductLabelMap((prev) => {
          const next = { ...prev };
          for (const item of items) {
            next[item._id] = item;
          }
          return next;
        });
      } catch {
        if (!cancelled) setProducts([]);
      } finally {
        if (!cancelled) setProductsLoading(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [scopeType, scopeSearch]);

  useEffect(() => {
    const q = formData.influencerIdentifier.trim();
    if (q.length < 2) {
      setInfluencerResults([]);
      setMatchedInfluencer(null);
      setInfluencerSearching(false);
      return;
    }

    let cancelled = false;
    setInfluencerSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await api.get("/admin/coupons/lookup-influencer", { params: { q } });
        if (cancelled) return;
        const list: InfluencerCandidate[] = Array.isArray(res.data?.data) ? res.data.data : [];
        setInfluencerResults(list);

        const qLower = q.toLowerCase();
        const qDigits = q.replace(/\D/g, "").slice(-10);
        const exact = list.find((u) => {
          const emailMatch = u.email && u.email.toLowerCase() === qLower;
          const uDigits = (u.phone || "").replace(/\D/g, "").slice(-10);
          const phoneMatch = qDigits.length === 10 && uDigits === qDigits;
          return Boolean(emailMatch || phoneMatch);
        });
        setMatchedInfluencer(exact || null);
      } catch {
        if (!cancelled) {
          setInfluencerResults([]);
          setMatchedInfluencer(null);
        }
      } finally {
        if (!cancelled) setInfluencerSearching(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [formData.influencerIdentifier]);

  const topLevelCategories = useMemo(
    () => categories.filter((c) => !c.parentCategory),
    [categories]
  );

  const categoryNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of categories) {
      map.set(c._id, c.name);
    }
    return map;
  }, [categories]);

  const filteredTopCategories = useMemo(() => {
    const q = scopeSearch.trim().toLowerCase();
    if (!q) return topLevelCategories;
    return topLevelCategories.filter((c) => c.name.toLowerCase().includes(q));
  }, [topLevelCategories, scopeSearch]);

  const groupedSubcategories = useMemo(() => {
    const q = scopeSearch.trim().toLowerCase();
    const groups = new Map<string, { parentName: string; items: CategoryOption[] }>();

    for (const c of categories) {
      if (!c.parentCategory) continue;
      const parentId =
        typeof c.parentCategory === "object" ? c.parentCategory._id : String(c.parentCategory);
      const parentName =
        (typeof c.parentCategory === "object" ? c.parentCategory.name : categoryNameById.get(parentId)) ||
        "Other";

      if (q && !c.name.toLowerCase().includes(q) && !parentName.toLowerCase().includes(q)) {
        continue;
      }

      const existing = groups.get(parentId);
      if (existing) {
        existing.items.push(c);
      } else {
        groups.set(parentId, { parentName, items: [c] });
      }
    }

    return Array.from(groups.values()).sort((a, b) => a.parentName.localeCompare(b.parentName));
  }, [categories, categoryNameById, scopeSearch]);

  const handleScopeTypeChange = (nextScope: CouponScopeType) => {
    setScopeType(nextScope);
    setScopeSearch("");
    setFormData((prev) => ({
      ...prev,
      applicableCategoryIds: [],
      applicableProductIds: [],
    }));
  };

  const toggleCategoryId = (id: string) => {
    setFormData((prev) => {
      const exists = prev.applicableCategoryIds.includes(id);
      return {
        ...prev,
        applicableCategoryIds: exists
          ? prev.applicableCategoryIds.filter((x) => x !== id)
          : [...prev.applicableCategoryIds, id],
      };
    });
  };

  const toggleProductId = (id: string) => {
    setFormData((prev) => {
      const exists = prev.applicableProductIds.includes(id);
      return {
        ...prev,
        applicableProductIds: exists
          ? prev.applicableProductIds.filter((x) => x !== id)
          : [...prev.applicableProductIds, id],
      };
    });
  };

  const selectedScopeIds =
    scopeType === "PRODUCT" ? formData.applicableProductIds : formData.applicableCategoryIds;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    const discountVal = Number(formData.discountValue);
    const minOrderVal = Number(formData.minOrderValue || 0);
    if (formData.discountType === "FIXED" && minOrderVal <= discountVal) {
      setError(
        `Minimum order subtotal must be greater than the fixed discount (₹${discountVal}) so orders cannot become free.`
      );
      return;
    }

    if (scopeType === "CATEGORY" && formData.applicableCategoryIds.length === 0) {
      setError("Please select at least one category, or switch scope to All products.");
      return;
    }
    if (scopeType === "SUBCATEGORY" && formData.applicableCategoryIds.length === 0) {
      setError("Please select at least one subcategory, or switch scope to All products.");
      return;
    }
    if (scopeType === "PRODUCT" && formData.applicableProductIds.length === 0) {
      setError("Please select at least one product, or switch scope to All products.");
      return;
    }

    const trimmedInfluencer = formData.influencerIdentifier.trim();
    if (trimmedInfluencer && Number(formData.influencerRewardValue || 0) <= 0) {
      setError("Please enter a positive influencer reward value when linking an influencer.");
      return;
    }

    setSaving(true);

    const payload = {
      ...formData,
      code: formData.code.trim().toUpperCase(),
      discountValue: Number(formData.discountValue),
      minOrderValue: Number(formData.minOrderValue || 0),
      maxDiscountAmount: formData.maxDiscountAmount ? Number(formData.maxDiscountAmount) : undefined,
      usageLimit: formData.usageLimit ? Number(formData.usageLimit) : undefined,
      perUserUsageLimit: Number(formData.perUserUsageLimit || 1),
      startsAt: formData.startsAt ? new Date(formData.startsAt).toISOString() : undefined,
      expiresAt: formData.expiresAt ? new Date(formData.expiresAt).toISOString() : undefined,
      applicableCategoryIds:
        scopeType === "CATEGORY" || scopeType === "SUBCATEGORY"
          ? formData.applicableCategoryIds
          : [],
      applicableProductIds:
        scopeType === "PRODUCT" ? formData.applicableProductIds : [],
      influencerIdentifier: trimmedInfluencer ? trimmedInfluencer : isEditing ? "" : undefined,
      influencerRewardType: trimmedInfluencer ? formData.influencerRewardType : undefined,
      influencerRewardValue: trimmedInfluencer ? Number(formData.influencerRewardValue) : undefined,
    };

    try {
      if (isEditing) {
        await api.put(`/admin/coupons/${couponId}`, payload);
      } else {
        await api.post(`/admin/coupons`, payload);
      }
      router.push("/admin/coupons");
    } catch (err: any) {
      setError(err.response?.data?.message || "Failed to save coupon");
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col h-full relative pb-20 max-w-4xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between gap-4 mb-8 border-b border-outline-variant pb-4">
        <div>
          <h2 className="font-headline-lg text-headline-lg font-bold text-on-surface">
            {isEditing ? `Edit Coupon: ${formData.code}` : "Create New Coupon"}
          </h2>
          <p className="font-body-sm text-on-surface-variant mt-1">
            Configure discount values, validity periods, and usage limits.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => router.back()}
            className="px-4 py-2 rounded border border-outline text-on-surface font-body-sm font-semibold hover:bg-surface-container-low transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded bg-primary text-on-primary font-body-sm font-bold hover:bg-primary-fixed-variant transition-colors flex items-center gap-2 disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-[18px]">save</span>
            {saving ? "Saving..." : "Save Coupon"}
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-6 p-4 bg-error-container/20 text-error border border-error/20 rounded-lg font-body-sm flex items-center gap-2">
          <span className="material-symbols-outlined text-[18px]">error_outline</span>
          {error}
        </div>
      )}

      {/* Main Settings Card */}
      <div className="bg-surface-container-lowest border border-outline-variant rounded-xl p-6 space-y-6 shadow-sm">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">Coupon Code *</label>
            <input
              required
              type="text"
              placeholder="e.g. SUMMER30"
              className="w-full bg-surface font-mono font-bold text-primary uppercase border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
              value={formData.code}
              onChange={(e) => setFormData({ ...formData, code: e.target.value.toUpperCase() })}
            />
          </div>

          <div>
            <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">Status</label>
            <select
              className="w-full bg-surface text-on-surface border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
              value={formData.status}
              onChange={(e) => setFormData({ ...formData, status: e.target.value })}
            >
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">Description</label>
          <input
            type="text"
            placeholder="e.g. Summer Drop 30% discount on orders over ₹1,500"
            className="w-full bg-surface text-on-surface border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
            value={formData.description}
            onChange={(e) => setFormData({ ...formData, description: e.target.value })}
          />
        </div>

        {/* Discount Details */}
        <div className="pt-6 border-t border-outline-variant/30 grid grid-cols-1 md:grid-cols-3 gap-6">
          <div>
            <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">Discount Type *</label>
            <select
              className="w-full bg-surface text-on-surface border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
              value={formData.discountType}
              onChange={(e) => setFormData({ ...formData, discountType: e.target.value })}
            >
              <option value="PERCENTAGE">Percentage (%)</option>
              <option value="FIXED">Fixed Amount (₹)</option>
            </select>
          </div>

          <div>
            <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">Discount Value *</label>
            <input
              required
              type="number"
              min="0.01"
              step="any"
              className="w-full bg-surface text-on-surface border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
              value={formData.discountValue}
              onChange={(e) => setFormData({ ...formData, discountValue: Number(e.target.value) })}
            />
          </div>

          <div>
            <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">Max Discount (₹) <span className="normal-case opacity-50">(Optional)</span></label>
            <input
              type="number"
              min="0"
              placeholder="e.g. 500"
              className="w-full bg-surface text-on-surface border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
              value={formData.maxDiscountAmount}
              onChange={(e) => setFormData({ ...formData, maxDiscountAmount: Number(e.target.value) })}
            />
          </div>
        </div>

        {/* Restrictions & Validity */}
        <div className="pt-6 border-t border-outline-variant/30 grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">Min Order Subtotal (₹)</label>
            <input
              type="number"
              min="0"
              className="w-full bg-surface text-on-surface border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
              value={formData.minOrderValue}
              onChange={(e) => setFormData({ ...formData, minOrderValue: Number(e.target.value) })}
            />
          </div>

          <div>
            <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">Per-User Limit</label>
            <input
              type="number"
              min="1"
              className="w-full bg-surface text-on-surface border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
              value={formData.perUserUsageLimit}
              onChange={(e) => setFormData({ ...formData, perUserUsageLimit: Number(e.target.value) })}
            />
          </div>

          <div>
            <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">Global Total Limit <span className="normal-case opacity-50">(0 = unlimited)</span></label>
            <input
              type="number"
              min="0"
              className="w-full bg-surface text-on-surface border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
              value={formData.usageLimit}
              onChange={(e) => setFormData({ ...formData, usageLimit: Number(e.target.value) })}
            />
          </div>

          <div>
            <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">Expiry Date & Time <span className="normal-case opacity-50">(Optional)</span></label>
            <input
              type="datetime-local"
              className="w-full bg-surface text-on-surface border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
              value={formData.expiresAt}
              onChange={(e) => setFormData({ ...formData, expiresAt: e.target.value })}
            />
          </div>
        </div>

        {/* Applicability Scope */}
        <div className="pt-6 border-t border-outline-variant/30 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="flex-1 max-w-sm">
              <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">
                Coupon Scope
              </label>
              <select
                className="w-full bg-surface text-on-surface border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
                value={scopeType}
                onChange={(e) => handleScopeTypeChange(e.target.value as CouponScopeType)}
              >
                <option value="ALL">All products</option>
                <option value="CATEGORY">Specific categories</option>
                <option value="SUBCATEGORY">Specific subcategories</option>
                <option value="PRODUCT">Specific products</option>
              </select>
            </div>
            {scopeType !== "ALL" && (
              <div className="text-xs font-mono font-semibold text-primary bg-primary-container/20 border border-primary/20 rounded-md px-3 py-2 tabular-nums self-start sm:self-auto">
                {selectedScopeIds.length} selected
              </div>
            )}
          </div>

          {scopeType !== "ALL" && (
            <div className="bg-surface border border-outline-variant rounded-lg p-4 space-y-3">
              <div className="relative">
                <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-outline text-[18px]">
                  search
                </span>
                <input
                  type="text"
                  placeholder={
                    scopeType === "CATEGORY"
                      ? "Search categories..."
                      : scopeType === "SUBCATEGORY"
                        ? "Search subcategories or parent category..."
                        : "Search products by name..."
                  }
                  className="w-full pl-10 pr-4 py-2.5 bg-surface-container-lowest border border-outline-variant rounded text-sm text-on-surface focus:outline-none focus:border-primary"
                  value={scopeSearch}
                  onChange={(e) => setScopeSearch(e.target.value)}
                />
              </div>

              {selectedScopeIds.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {selectedScopeIds.map((id) => {
                    const label =
                      scopeType === "PRODUCT"
                        ? productLabelMap[id]?.name || id
                        : categoryNameById.get(id) || id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() =>
                          scopeType === "PRODUCT" ? toggleProductId(id) : toggleCategoryId(id)
                        }
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-primary-container/25 border border-primary/30 text-xs font-medium text-on-surface hover:bg-primary-container/40 transition-colors duration-150 ease-out active:scale-[0.97]"
                        title="Remove"
                      >
                        <span className="truncate max-w-[200px]">{label}</span>
                        <span className="material-symbols-outlined text-[14px] flex-shrink-0 text-on-surface-variant">
                          close
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="max-h-64 overflow-y-auto border border-outline-variant/60 rounded-md divide-y divide-outline-variant/30 bg-surface-container-lowest">
                {(scopeType === "CATEGORY" || scopeType === "SUBCATEGORY") && categoriesLoading ? (
                  <div className="p-4 text-xs text-on-surface-variant text-center">Loading categories...</div>
                ) : scopeType === "CATEGORY" ? (
                  filteredTopCategories.length === 0 ? (
                    <div className="p-4 text-xs text-on-surface-variant text-center">No matching categories found.</div>
                  ) : (
                    filteredTopCategories.map((cat) => {
                      const checked = formData.applicableCategoryIds.includes(cat._id);
                      return (
                        <label
                          key={cat._id}
                          className="flex items-center gap-3 px-3.5 py-2.5 cursor-pointer hover:bg-surface-container-low transition-colors duration-150 ease-out"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCategoryId(cat._id)}
                            className="h-4 w-4 rounded border-outline accent-primary flex-shrink-0"
                          />
                          <span className="text-sm text-on-surface font-medium">{cat.name}</span>
                        </label>
                      );
                    })
                  )
                ) : scopeType === "SUBCATEGORY" ? (
                  groupedSubcategories.length === 0 ? (
                    <div className="p-4 text-xs text-on-surface-variant text-center">No matching subcategories found.</div>
                  ) : (
                    groupedSubcategories.map((group) => (
                      <div key={group.parentName}>
                        <div className="px-3.5 py-1.5 bg-surface-container-low text-[11px] font-mono uppercase tracking-wider text-on-surface-variant font-semibold sticky top-0">
                          {group.parentName}
                        </div>
                        <div className="divide-y divide-outline-variant/20">
                          {group.items.map((sub) => {
                            const checked = formData.applicableCategoryIds.includes(sub._id);
                            return (
                              <label
                                key={sub._id}
                                className="flex items-center gap-3 px-3.5 py-2.5 pl-6 cursor-pointer hover:bg-surface-container-low transition-colors duration-150 ease-out"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleCategoryId(sub._id)}
                                  className="h-4 w-4 rounded border-outline accent-primary flex-shrink-0"
                                />
                                <span className="text-sm text-on-surface">{sub.name}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))
                  )
                ) : productsLoading ? (
                  <div className="p-4 text-xs text-on-surface-variant text-center">Searching products...</div>
                ) : products.length === 0 ? (
                  <div className="p-4 text-xs text-on-surface-variant text-center">No matching products found.</div>
                ) : (
                  products.map((prod) => {
                    const checked = formData.applicableProductIds.includes(prod._id);
                    return (
                      <label
                        key={prod._id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 cursor-pointer hover:bg-surface-container-low transition-colors duration-150 ease-out"
                      >
                        <span className="flex items-center gap-3 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleProductId(prod._id)}
                            className="h-4 w-4 rounded border-outline accent-primary flex-shrink-0"
                          />
                          <span className="text-sm text-on-surface truncate">{prod.name}</span>
                        </span>
                        {typeof prod.basePrice === "number" && (
                          <span className="text-xs font-mono text-on-surface-variant tabular-nums flex-shrink-0">
                            ₹{prod.basePrice.toLocaleString("en-IN")}
                          </span>
                        )}
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {/* Influencer Partner Link (Optional) */}
        <div className="pt-6 border-t border-outline-variant/30 space-y-4">
          <div>
            <h3 className="font-headline-sm text-base font-bold text-on-surface">
              Influencer Partner Link <span className="text-xs font-normal text-on-surface-variant">(Optional)</span>
            </h3>
            <p className="text-xs text-on-surface-variant mt-0.5">
              Link this coupon to an existing user by email or 10-digit mobile number to award them loyalty points on successful sales.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="relative">
              <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">
                Influencer Email or Mobile
              </label>
              <input
                type="text"
                placeholder="Search name, email or 10-digit mobile"
                className="w-full bg-surface text-on-surface border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
                value={formData.influencerIdentifier}
                onFocus={() => {
                  if (influencerResults.length > 0) setInfluencerDropdownOpen(true);
                }}
                onBlur={() => {
                  setTimeout(() => setInfluencerDropdownOpen(false), 150);
                }}
                onChange={(e) => {
                  setFormData({ ...formData, influencerIdentifier: e.target.value });
                  setInfluencerDropdownOpen(true);
                }}
              />
              {influencerDropdownOpen && formData.influencerIdentifier.trim().length >= 2 && (influencerSearching || influencerResults.length > 0) && (
                <div className="absolute z-20 left-0 right-0 mt-1 bg-surface-container-lowest border border-outline-variant rounded-lg shadow-lg max-h-56 overflow-y-auto">
                  {influencerSearching && influencerResults.length === 0 ? (
                    <div className="px-3 py-2 text-xs text-on-surface-variant">Searching customers...</div>
                  ) : (
                    influencerResults.map((cand) => (
                      <button
                        key={cand._id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          const chosenId = cand.email || cand.phone || "";
                          setFormData((prev) => ({ ...prev, influencerIdentifier: chosenId }));
                          setMatchedInfluencer(cand);
                          setInfluencerDropdownOpen(false);
                        }}
                        className="w-full text-left px-3 py-2 hover:bg-surface-container-low border-b border-outline-variant/20 last:border-b-0 transition-colors cursor-pointer"
                      >
                        <div className="text-xs font-bold text-on-surface">{cand.name}</div>
                        <div className="text-[11px] font-mono text-on-surface-variant">
                          {[cand.email, cand.phone].filter(Boolean).join(" · ")}
                        </div>
                      </button>
                    ))
                  )}
                </div>
              )}
              {matchedInfluencer ? (
                <p className="mt-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-2.5 py-1">
                  Account: <strong>{matchedInfluencer.name}</strong>
                  {[matchedInfluencer.email, matchedInfluencer.phone].filter(Boolean).length > 0
                    ? ` (${[matchedInfluencer.email, matchedInfluencer.phone].filter(Boolean).join(" · ")})`
                    : ""}
                </p>
              ) : !influencerSearching &&
                formData.influencerIdentifier.trim().length >= 5 &&
                (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.influencerIdentifier.trim()) ||
                  formData.influencerIdentifier.replace(/\D/g, "").length === 10) ? (
                <p className="mt-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2.5 py-1">
                  No active customer account found for this email/mobile.
                </p>
              ) : null}
            </div>

            <div>
              <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">
                Influencer Reward Type
              </label>
              <select
                className="w-full bg-surface text-on-surface border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
                value={formData.influencerRewardType}
                onChange={(e) => setFormData({ ...formData, influencerRewardType: e.target.value })}
              >
                <option value="PERCENTAGE">Percentage (%) of paid amount</option>
                <option value="FIXED">Fixed Points (pts per sale)</option>
              </select>
            </div>

            <div>
              <label className="block font-label-caps text-label-caps text-on-surface-variant mb-2 uppercase">
                Reward Value
              </label>
              <input
                type="number"
                min="0"
                step="any"
                placeholder={formData.influencerRewardType === "PERCENTAGE" ? "e.g. 5" : "e.g. 100"}
                className="w-full bg-surface text-on-surface border border-outline-variant rounded px-4 py-3 focus:outline-none focus:border-primary"
                value={formData.influencerRewardValue || ""}
                onChange={(e) => setFormData({ ...formData, influencerRewardValue: Number(e.target.value) })}
              />
            </div>
          </div>
        </div>
      </div>
    </form>
  );
}
