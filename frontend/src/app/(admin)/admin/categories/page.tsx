"use client";

import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import Image from "next/image";
import { api } from "@/lib/api";
import { CategoryFocalPointPicker } from "@/components/admin/CategoryFocalPointPicker";
import {
  DEFAULT_CATEGORY_FOCUS,
  DEFAULT_CATEGORY_ZOOM,
  clampCategoryZoom,
  clampFocusPercent,
  getCategoryFocalPoint,
  getCategoryImageStyle,
  getCategoryInitials,
  isConfiguredNextImageSrc,
  isValidCategoryImageUrl,
} from "@/lib/categoryCircle";
import {
  Plus,
  Search,
  X,
  Edit2,
  Trash2,
  AlertCircle,
  CheckCircle2,
  FolderTree,
  RotateCcw,
  Eye,
  EyeOff,
  CornerDownRight,
  Loader2,
  Upload,
} from "lucide-react";

interface CategoryParentRef {
  _id: string;
  name: string;
  slug: string;
  status?: string;
}

interface CategoryItem {
  _id: string;
  name: string;
  slug: string;
  description?: string;
  image?: string;
  imageFocusX?: number;
  imageFocusY?: number;
  imageZoom?: number;
  parentCategory?: string | CategoryParentRef | null;
  displayOrder: number;
  status: "ACTIVE" | "INACTIVE";
  productCount?: number;
  createdAt?: string;
  updatedAt?: string;
}
function extractErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "response" in err) {
    const res = err.response;
    if (res && typeof res === "object" && "data" in res) {
      const data = res.data;
      if (data && typeof data === "object" && "message" in data && typeof data.message === "string") {
        return data.message;
      }
    }
  }
  if (err instanceof Error) {
    return err.message;
  }
  return fallback;
}

function CategoryThumbnail({
  src,
  alt,
  focusX,
  focusY,
  zoom,
}: {
  src?: string;
  alt: string;
  focusX?: number;
  focusY?: number;
  zoom?: number;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const isValidUrl = isValidCategoryImageUrl(src) && failedSrc !== src;

  if (!isValidUrl) {
    return (
      <div className="w-10 h-10 rounded-lg bg-surface-container-high border border-outline-variant/40 flex items-center justify-center text-on-surface-variant font-mono font-bold text-xs uppercase select-none shrink-0 shadow-2xs">
        {getCategoryInitials(alt)}
      </div>
    );
  }

  return (
    <div className="w-10 h-10 rounded-lg bg-white overflow-hidden relative border border-outline-variant/30 shrink-0 shadow-2xs">
      <Image
        key={src}
        src={src!}
        alt={alt}
        fill
        sizes="40px"
        unoptimized={!isConfiguredNextImageSrc(src)}
        style={getCategoryImageStyle(focusX, focusY, zoom)}
        onError={() => setFailedSrc(src || null)}
      />
    </div>
  );
}

export default function AdminCategoriesPage() {
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [bannerFeedback, setBannerFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "INACTIVE">("ALL");

  // Drawer / Form state
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<CategoryItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  // Form Fields
  const [formData, setFormData] = useState({
    name: "",
    slug: "",
    description: "",
    image: "",
    imageFocusX: DEFAULT_CATEGORY_FOCUS,
    imageFocusY: DEFAULT_CATEGORY_FOCUS,
    imageZoom: DEFAULT_CATEGORY_ZOOM,
    parentCategory: "",
    displayOrder: 0,
    status: "ACTIVE" as "ACTIVE" | "INACTIVE",
  });
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Delete Confirmation State
  const [categoryToDelete, setCategoryToDelete] = useState<CategoryItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  // Status Toggling State
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const fetchCategories = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get("/admin/categories");
      if (res.data?.success && Array.isArray(res.data.data)) {
        setCategories(res.data.data);
      }
      setError("");
    } catch {
      setError("Failed to fetch product categories. Please check server connectivity.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCategories();
  }, [fetchCategories]);

  const handleCloseDrawer = useCallback(() => {
    setIsDrawerOpen(false);
    setEditingCategory(null);
    setFormError("");
    setUploadError("");
    setUploadProgress(null);
    setUploadingImage(false);
  }, []);

  // Close modals on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (categoryToDelete) setCategoryToDelete(null);
        else if (isDrawerOpen) handleCloseDrawer();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isDrawerOpen, categoryToDelete, handleCloseDrawer]);

  // Auto-generate slug from name on create
  const handleNameChange = (name: string) => {
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-");

    if (!editingCategory) {
      setFormData((prev) => ({ ...prev, name, slug }));
    } else {
      setFormData((prev) => ({ ...prev, name }));
    }
  };

  const handleOpenCreate = () => {
    setEditingCategory(null);
    setFormData({
      name: "",
      slug: "",
      description: "",
      image: "",
      imageFocusX: DEFAULT_CATEGORY_FOCUS,
      imageFocusY: DEFAULT_CATEGORY_FOCUS,
      imageZoom: DEFAULT_CATEGORY_ZOOM,
      parentCategory: "",
      displayOrder: categories.length + 1,
      status: "ACTIVE",
    });
    setFormError("");
    setUploadError("");
    setUploadProgress(null);
    setIsDrawerOpen(true);
  };

  const handleOpenEdit = (category: CategoryItem) => {
    setEditingCategory(category);
    const parentId = category.parentCategory
      ? typeof category.parentCategory === "object"
        ? category.parentCategory._id
        : category.parentCategory
      : "";
    const focalPoint = getCategoryFocalPoint(category.imageFocusX, category.imageFocusY);

    setFormData({
      name: category.name,
      slug: category.slug,
      description: category.description || "",
      image: category.image || "",
      imageFocusX: focalPoint.x,
      imageFocusY: focalPoint.y,
      imageZoom: clampCategoryZoom(category.imageZoom, DEFAULT_CATEGORY_ZOOM),
      parentCategory: parentId || "",
      displayOrder: category.displayOrder || 0,
      status: category.status,
    });
    setFormError("");
    setUploadError("");
    setUploadProgress(null);
    setIsDrawerOpen(true);
  };

  const handleCategoryImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const validTypes = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
    if (!validTypes.includes(file.type)) {
      setUploadError("Invalid format. Allowed: JPEG, PNG, WEBP.");
      e.target.value = "";
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setUploadError("File exceeds the 5MB upload limit.");
      e.target.value = "";
      return;
    }

    setUploadingImage(true);
    setUploadError("");
    setUploadProgress(0);

    try {
      const bodyFormData = new FormData();
      bodyFormData.append("file", file);
      bodyFormData.append("category", "product");

      const res = await api.post("/upload/image", bodyFormData, {
        headers: { "Content-Type": "multipart/form-data" },
        timeout: 120000,
        onUploadProgress: (progressEvent) => {
          if (progressEvent.total) {
            setUploadProgress(Math.round((progressEvent.loaded * 100) / progressEvent.total));
          }
        },
      });

      if (res.data?.success && res.data?.data?.url) {
        setFormData((prev) => ({
          ...prev,
          image: res.data.data.url,
        }));
      } else {
        setUploadError(res.data?.message || "Image upload failed. Please try again.");
      }
    } catch (err: unknown) {
      const errObj = err as { code?: string; response?: { data?: { message?: string } } };
      const msg =
        errObj.code === "ECONNABORTED"
          ? "Upload timed out. Please check your connection and try again."
          : errObj.response?.data?.message || extractErrorMessage(err, "Image upload failed. Please try again.");
      setUploadError(msg);
    } finally {
      setUploadingImage(false);
      setUploadProgress(null);
      e.target.value = "";
    }
  };


  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError("");
    try {
      const payload = {
        name: formData.name.trim(),
        slug: formData.slug.trim(),
        description: formData.description.trim() || undefined,
        image: formData.image.trim() || undefined,
        imageFocusX: clampFocusPercent(formData.imageFocusX, DEFAULT_CATEGORY_FOCUS),
        imageFocusY: clampFocusPercent(formData.imageFocusY, DEFAULT_CATEGORY_FOCUS),
        imageZoom: clampCategoryZoom(formData.imageZoom, DEFAULT_CATEGORY_ZOOM),
        parentCategory: formData.parentCategory || null,
        displayOrder: Number(formData.displayOrder || 0),
        status: formData.status,
      };

      if (editingCategory) {
        await api.put(`/admin/categories/${editingCategory._id}`, payload);
        setBannerFeedback({ type: "success", text: `Category "${payload.name}" updated successfully.` });
      } else {
        await api.post("/admin/categories", payload);
        setBannerFeedback({ type: "success", text: `Category "${payload.name}" created successfully.` });
      }

      handleCloseDrawer();
      await fetchCategories();
      setTimeout(() => setBannerFeedback(null), 5000);
    } catch (err: unknown) {
      setFormError(extractErrorMessage(err, "Failed to save category"));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (cat: CategoryItem) => {
    setTogglingId(cat._id);
    const nextStatus = cat.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    try {
      await api.patch(`/admin/categories/${cat._id}/status`, { status: nextStatus });
      setBannerFeedback({
        type: "success",
        text: `Category "${cat.name}" is now ${nextStatus.toLowerCase()}.`,
      });
      await fetchCategories();
      setTimeout(() => setBannerFeedback(null), 4000);
    } catch (err: unknown) {
      setBannerFeedback({ type: "error", text: extractErrorMessage(err, "Failed to update category status") });
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!categoryToDelete) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await api.delete(`/admin/categories/${categoryToDelete._id}`);
      setBannerFeedback({
        type: "success",
        text: `Category "${categoryToDelete.name}" was deleted successfully.`,
      });
      setCategoryToDelete(null);
      await fetchCategories();
      setTimeout(() => setBannerFeedback(null), 5000);
    } catch (err: unknown) {
      setDeleteError(extractErrorMessage(err, "Failed to delete category"));
    } finally {
      setDeleting(false);
    }
  };

  // Hierarchy rules for Parent selector
  const hasSubcategories = useMemo(() => {
    if (!editingCategory) return false;
    return categories.some((c) => {
      const pId = c.parentCategory
        ? typeof c.parentCategory === "object"
          ? c.parentCategory._id
          : c.parentCategory
        : null;
      return pId === editingCategory._id;
    });
  }, [editingCategory, categories]);

  const validParentOptions = useMemo(() => {
    return categories.filter((c) => {
      // Must be a root category itself (cannot nest beyond 2 levels)
      if (c.parentCategory) return false;
      // Cannot be itself
      if (editingCategory && c._id === editingCategory._id) return false;
      return true;
    });
  }, [categories, editingCategory]);

  // Hierarchical display ordering & filtering
  const displayItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();

    // If searching, show matching items directly
    if (query || statusFilter !== "ALL") {
      return categories.filter((c) => {
        const matchesQuery =
          !query || c.name.toLowerCase().includes(query) || c.slug.toLowerCase().includes(query);
        const matchesStatus = statusFilter === "ALL" || c.status === statusFilter;
        return matchesQuery && matchesStatus;
      });
    }

    // Default hierarchical view: Root categories with children indented below them
    const roots = categories
      .filter((c) => !c.parentCategory)
      .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));

    const childrenMap = new Map<string, CategoryItem[]>();
    for (const c of categories) {
      if (c.parentCategory) {
        const pId = typeof c.parentCategory === "object" ? c.parentCategory._id : c.parentCategory;
        if (pId) {
          const list = childrenMap.get(pId) || [];
          list.push(c);
          childrenMap.set(pId, list);
        }
      }
    }

    const ordered: CategoryItem[] = [];
    for (const root of roots) {
      ordered.push(root);
      const children = childrenMap.get(root._id) || [];
      children.sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
      for (const child of children) {
        ordered.push(child);
      }
    }

    // Include any orphaned categories if present
    for (const c of categories) {
      if (!ordered.some((item) => item._id === c._id)) {
        ordered.push(c);
      }
    }

    return ordered;
  }, [categories, searchQuery, statusFilter]);

  const totalCount = categories.length;
  const activeCount = categories.filter((c) => c.status === "ACTIVE").length;
  const inactiveCount = totalCount - activeCount;

  return (
    <div className="space-y-6">
      {/* ─── 1. Page Header ────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-outline-variant/30 pb-5">
        <div>
          <h1 className="font-headline-lg text-2xl sm:text-3xl font-black text-on-surface uppercase tracking-tight">
            Categories
          </h1>
          <p className="font-body-sm text-xs text-on-surface-variant mt-1">
            Manage product taxonomy, two-level category trees, thumbnails, and active products.
          </p>
        </div>
        <button
          type="button"
          onClick={handleOpenCreate}
          className="inline-flex items-center gap-2 px-4 py-2.5 bg-primary text-white font-mono text-xs uppercase font-bold tracking-wider rounded-lg hover:bg-primary/90 transition-transform active:scale-95 shrink-0 shadow-xs cursor-pointer touch-target-base justify-center"
        >
          <Plus className="w-4 h-4" />
          <span>Add Category</span>
        </button>
      </div>

      {/* Global Feedback Banner */}
      {bannerFeedback && (
        <div
          role="status"
          aria-live="polite"
          className={`p-3.5 rounded-xl border text-xs font-mono flex items-center justify-between gap-3 animate-in fade-in duration-200 ${
            bannerFeedback.type === "success"
              ? "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800"
              : "bg-red-50 text-red-800 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800"
          }`}
        >
          <div className="flex items-center gap-2">
            {bannerFeedback.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
            )}
            <span>{bannerFeedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerFeedback(null)}
            className="p-1 hover:opacity-75 cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div className="p-4 bg-red-50 text-red-600 border border-red-200 rounded-xl text-xs font-mono flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* ─── 2. Summary KPI Cards (with loading skeletons) ─────────────── */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {/* Total Categories */}
        <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-5 shadow-xs flex flex-col justify-between h-28">
          <span className="font-mono text-[11px] uppercase tracking-wider text-on-surface-variant font-bold">
            Total Categories
          </span>
          {loading ? (
            <div className="h-8 w-20 bg-surface-container animate-pulse rounded-md" />
          ) : (
            <div className="flex items-baseline justify-between">
              <span className="font-price-lg text-2xl sm:text-3xl font-black text-on-surface">
                {totalCount}
              </span>
              <span className="font-mono text-[11px] text-neutral-400">Taxonomy Nodes</span>
            </div>
          )}
        </div>

        {/* Active Categories */}
        <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-5 shadow-xs flex flex-col justify-between h-28 border-l-4 border-l-emerald-600">
          <span className="font-mono text-[11px] uppercase tracking-wider text-emerald-700 dark:text-emerald-400 font-bold">
            Active Categories
          </span>
          {loading ? (
            <div className="h-8 w-20 bg-surface-container animate-pulse rounded-md" />
          ) : (
            <div className="flex items-baseline justify-between">
              <span className="font-price-lg text-2xl sm:text-3xl font-black text-emerald-700 dark:text-emerald-400">
                {activeCount}
              </span>
              <span className="font-mono text-[11px] text-neutral-400">Live on Storefront</span>
            </div>
          )}
        </div>

        {/* Inactive Categories */}
        <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-5 shadow-xs flex flex-col justify-between h-28 border-l-4 border-l-neutral-400">
          <span className="font-mono text-[11px] uppercase tracking-wider text-on-surface-variant font-bold">
            Inactive Categories
          </span>
          {loading ? (
            <div className="h-8 w-20 bg-surface-container animate-pulse rounded-md" />
          ) : (
            <div className="flex items-baseline justify-between">
              <span className="font-price-lg text-2xl sm:text-3xl font-black text-neutral-600 dark:text-neutral-400">
                {inactiveCount}
              </span>
              <span className="font-mono text-[11px] text-neutral-400">Hidden from Store</span>
            </div>
          )}
        </div>
      </section>

      {/* ─── 3. Category Management Toolbar ────────────────────────────── */}
      <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-3.5 sm:p-4 shadow-xs flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1 max-w-xl">
          {/* Search Box */}
          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search categories by name or slug..."
              className="w-full pl-9 pr-8 py-2 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg focus:outline-none focus:border-primary text-on-surface placeholder:text-neutral-400"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-on-surface p-0.5 cursor-pointer"
                aria-label="Clear search query"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Status Filter */}
          <div className="flex items-center gap-1.5">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as "ALL" | "ACTIVE" | "INACTIVE")}
              aria-label="Filter categories by status"
              className="px-3 py-2 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg focus:outline-none focus:border-primary text-on-surface font-mono uppercase cursor-pointer"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">Active Only</option>
              <option value="INACTIVE">Inactive Only</option>
            </select>
          </div>
        </div>

        {/* Results summary & Clear action */}
        <div className="flex items-center justify-between sm:justify-end gap-3 font-mono text-xs text-on-surface-variant pt-1 sm:pt-0">
          <span>
            Showing <strong>{displayItems.length}</strong> of {totalCount}
          </span>
          {(searchQuery || statusFilter !== "ALL") && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setStatusFilter("ALL");
              }}
              className="inline-flex items-center gap-1 text-primary hover:underline font-bold cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Clear</span>
            </button>
          )}
        </div>
      </div>

      {/* ─── 4. Full-Width Taxonomy Table ──────────────────────────────── */}
      <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl overflow-hidden shadow-xs">
        {/* Mobile Category Card View (shown on screens < 768px) */}
        <div className="block md:hidden divide-y divide-outline-variant/20 p-3 space-y-3">
          {loading ? (
            <div className="py-12 text-center text-xs font-mono text-neutral-400">Loading taxonomy tree...</div>
          ) : displayItems.length === 0 ? (
            <div className="py-12 text-center text-xs font-mono text-neutral-500 uppercase font-bold">No matching categories found</div>
          ) : (
            displayItems.map((cat) => {
              const isChild = Boolean(cat.parentCategory);
              const parentName = typeof cat.parentCategory === "object" && cat.parentCategory ? cat.parentCategory.name : null;
              return (
                <div key={cat._id} className="bg-surface border border-outline-variant/30 rounded-xl p-3.5 space-y-3 shadow-xs">
                  <div className="flex items-start gap-3">
                    <CategoryThumbnail
                      src={cat.image}
                      alt={cat.name}
                      focusX={cat.imageFocusX}
                      focusY={cat.imageFocusY}
                      zoom={cat.imageZoom}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h4 className="font-headline-sm text-sm font-bold text-on-surface truncate flex items-center gap-1.5">
                            {isChild && <CornerDownRight className="w-3.5 h-3.5 text-neutral-400 shrink-0" />}
                            <span className="truncate">{cat.name}</span>
                          </h4>
                          <p className="text-[11px] font-mono text-neutral-500 truncate">/{cat.slug}</p>
                        </div>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase shrink-0 ${
                          cat.status === "ACTIVE" ? "bg-emerald-100 text-emerald-800" : "bg-neutral-100 text-neutral-600"
                        }`}>
                          {cat.status}
                        </span>
                      </div>
                      {parentName && (
                        <span className="inline-block mt-1 text-[10px] font-mono bg-surface-container-high px-1.5 py-0.5 rounded text-neutral-600">
                          Parent: {parentName}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs font-mono text-neutral-600 pt-2 border-t border-outline-variant/15">
                    <div>
                      <span className="text-[10px] text-neutral-400 block uppercase">Active Products</span>
                      <strong className="text-on-surface">{cat.productCount || 0}</strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-neutral-400 block uppercase">Display Order</span>
                      <strong className="text-on-surface">{cat.displayOrder}</strong>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-outline-variant/15 text-xs">
                    <button
                      type="button"
                      disabled={togglingId === cat._id}
                      onClick={() => handleToggleStatus(cat)}
                      className="px-3 py-1.5 text-xs font-mono font-bold rounded-lg border border-outline-variant/60 hover:bg-surface-container transition-colors min-h-[36px] flex items-center gap-1.5"
                    >
                      {cat.status === "ACTIVE" ? <EyeOff className="w-3.5 h-3.5 text-neutral-500" /> : <Eye className="w-3.5 h-3.5 text-emerald-600" />}
                      <span>{cat.status === "ACTIVE" ? "Deactivate" : "Activate"}</span>
                    </button>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(cat)}
                        className="p-2 text-on-surface-variant hover:text-primary rounded-lg border border-outline-variant/40 hover:bg-surface-container transition-colors flex items-center justify-center min-h-[36px] min-w-[36px]"
                        title="Edit category"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteError("");
                          setCategoryToDelete(cat);
                        }}
                        className="p-2 text-red-600 hover:text-red-700 rounded-lg border border-red-200/60 hover:bg-red-50 transition-colors flex items-center justify-center min-h-[36px] min-w-[36px]"
                        title="Delete category"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Data Table (hidden on mobile, shown on md+) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-surface-container-low border-b border-outline-variant/30 font-mono uppercase text-on-surface-variant text-[11px]">
                <th className="py-3.5 px-4 w-16">Image</th>
                <th className="py-3.5 px-4">Category</th>
                <th className="py-3.5 px-4">Active Products</th>
                <th className="py-3.5 px-4">Display Order</th>
                <th className="py-3.5 px-4">Status</th>
                <th className="py-3.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/20 font-body-sm">
              {loading ? (
                <tr>
                  <td colSpan={6} className="text-center py-16 text-neutral-400 font-mono">
                    <div className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-primary" />
                      <span>Loading taxonomy tree...</span>
                    </div>
                  </td>
                </tr>
              ) : displayItems.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-center py-16 space-y-2">
                    <FolderTree className="w-8 h-8 text-neutral-400 mx-auto" />
                    <p className="font-mono text-xs text-on-surface-variant uppercase font-bold">
                      {searchQuery || statusFilter !== "ALL"
                        ? "No matching categories found"
                        : "No categories in database"}
                    </p>
                    <p className="text-[11px] text-neutral-400">
                      {searchQuery || statusFilter !== "ALL"
                        ? "Try clearing filters to view all categories."
                        : "Click 'Add Category' above to create your first root category."}
                    </p>
                  </td>
                </tr>
              ) : (
                displayItems.map((cat) => {
                  const isChild = Boolean(cat.parentCategory);
                  const parentName =
                    typeof cat.parentCategory === "object" && cat.parentCategory
                      ? cat.parentCategory.name
                      : null;

                  return (
                    <tr
                      key={cat._id}
                      className="hover:bg-surface-container/50 transition-colors group"
                    >
                      {/* Image Thumbnail */}
                      <td className="py-3 px-4 w-16">
                        <CategoryThumbnail
                          src={cat.image}
                          alt={cat.name}
                          focusX={cat.imageFocusX}
                          focusY={cat.imageFocusY}
                          zoom={cat.imageZoom}
                        />
                      </td>

                      {/* Category & Hierarchy */}
                      <td className="py-3 px-4">
                        <div className="flex flex-col gap-0.5">
                          <div className={`flex items-center gap-2 ${isChild ? "pl-5 sm:pl-6" : ""}`}>
                            {isChild && (
                              <CornerDownRight className="w-3.5 h-3.5 text-primary shrink-0" />
                            )}
                            <span
                              className={`font-semibold text-on-surface text-sm tracking-tight ${
                                isChild ? "text-neutral-700 dark:text-neutral-200" : "font-black"
                              }`}
                            >
                              {cat.name}
                            </span>
                            {isChild ? (
                              <span className="inline-block px-1.5 py-0.5 rounded bg-surface-container text-neutral-500 font-mono text-[10px] font-medium border border-outline-variant/30">
                                Subcategory
                              </span>
                            ) : (
                              <span className="inline-block px-1.5 py-0.5 rounded bg-primary/10 text-primary font-mono text-[10px] font-bold border border-primary/20">
                                Root Category
                              </span>
                            )}
                          </div>
                          <div
                            className={`font-mono text-[11px] text-neutral-400 flex items-center gap-2 ${
                              isChild ? "pl-5 sm:pl-6" : ""
                            }`}
                          >
                            <span>/{cat.slug}</span>
                            {parentName && (
                              <span className="text-neutral-500">
                                &bull; Parent: <strong>{parentName}</strong>
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Active Products */}
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className="font-mono text-xs font-bold text-on-surface">
                          {cat.productCount || 0}{" "}
                          <span className="text-neutral-400 font-normal">active</span>
                        </span>
                      </td>

                      {/* Display Order */}
                      <td className="py-3 px-4 font-mono text-xs text-neutral-500 whitespace-nowrap">
                        {cat.displayOrder || 0}
                      </td>

                      {/* Status */}
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-block px-2.5 py-0.5 rounded-full border text-[10px] font-mono font-bold uppercase ${
                            cat.status === "ACTIVE"
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400"
                              : "bg-neutral-100 text-neutral-600 border-neutral-300 dark:bg-neutral-800 dark:text-neutral-400"
                          }`}
                        >
                          {cat.status}
                        </span>
                      </td>

                      {/* Actions (Plural) */}
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          {/* Toggle Active Status */}
                          <button
                            type="button"
                            disabled={togglingId === cat._id}
                            onClick={() => handleToggleStatus(cat)}
                            title={cat.status === "ACTIVE" ? "Deactivate category" : "Activate category"}
                            aria-label={`${cat.status === "ACTIVE" ? "Deactivate" : "Activate"} category ${cat.name}`}
                            className="p-2 rounded-lg text-neutral-500 hover:text-on-surface hover:bg-surface-container transition-colors disabled:opacity-40 cursor-pointer touch-target-base flex items-center justify-center"
                          >
                            {togglingId === cat._id ? (
                              <Loader2 className="w-4 h-4 animate-spin text-primary" />
                            ) : cat.status === "ACTIVE" ? (
                              <EyeOff className="w-4 h-4" />
                            ) : (
                              <Eye className="w-4 h-4 text-emerald-600" />
                            )}
                          </button>

                          {/* Edit Category */}
                          <button
                            type="button"
                            onClick={() => handleOpenEdit(cat)}
                            title="Edit category"
                            aria-label={`Edit category ${cat.name}`}
                            className="p-2 rounded-lg text-neutral-500 hover:text-primary hover:bg-surface-container transition-colors cursor-pointer touch-target-base flex items-center justify-center"
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>

                          {/* Delete Category */}
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteError("");
                              setCategoryToDelete(cat);
                            }}
                            title="Delete category"
                            aria-label={`Delete category ${cat.name}`}
                            className="p-2 rounded-lg text-neutral-500 hover:text-error hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors cursor-pointer touch-target-base flex items-center justify-center"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ─── 5. Slide-in Drawer for Create & Edit ───────────────────────── */}
      {isDrawerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="category-drawer-title"
          className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs animate-in fade-in duration-200"
          onClick={handleCloseDrawer}
        >
          <div
            className="w-full max-w-md bg-surface-container-lowest h-full shadow-2xl border-l border-outline-variant/30 flex flex-col overflow-y-auto custom-scrollbar"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="flex items-center justify-between px-6 py-5 border-b border-outline-variant/20 bg-surface">
              <div>
                <h2
                  id="category-drawer-title"
                  className="font-headline-sm text-lg font-bold text-on-surface uppercase tracking-tight"
                >
                  {editingCategory ? "Edit Category" : "Add New Category"}
                </h2>
                <p className="font-body-sm text-[11px] text-neutral-400 mt-0.5">
                  {editingCategory
                    ? `Updating "${editingCategory.name}"`
                    : "Create a root or child category in taxonomy."}
                </p>
              </div>
              <button
                type="button"
                onClick={handleCloseDrawer}
                className="p-2 text-neutral-400 hover:text-on-surface rounded-lg cursor-pointer touch-target-base flex items-center justify-center"
                aria-label="Close category drawer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Drawer Form */}
            <form onSubmit={handleFormSubmit} className="p-6 space-y-4 flex-1 flex flex-col">
              {formError && (
                <div
                  role="alert"
                  className="p-3 bg-red-50 text-red-700 border border-red-200 rounded-lg text-xs font-mono flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                  <span>{formError}</span>
                </div>
              )}

              {/* Name */}
              <div className="space-y-1.5">
                <label className="font-mono text-xs uppercase font-bold text-on-surface">
                  Category Name <span className="text-red-500">*</span>
                </label>
                <input
                  required
                  type="text"
                  placeholder="e.g. Nehru Jackets"
                  value={formData.name}
                  onChange={(e) => handleNameChange(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg focus:outline-none focus:border-primary text-on-surface"
                />
              </div>

              {/* Slug */}
              <div className="space-y-1.5">
                <label className="font-mono text-xs uppercase font-bold text-on-surface">
                  URL Slug <span className="text-red-500">*</span>
                </label>
                <input
                  required
                  type="text"
                  placeholder="oversized-t-shirts"
                  value={formData.slug}
                  onChange={(e) =>
                    setFormData((prev) => ({
                      ...prev,
                      slug: e.target.value.toLowerCase().replace(/\s+/g, "-"),
                    }))
                  }
                  className="w-full px-3.5 py-2.5 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg focus:outline-none focus:border-primary text-on-surface font-mono"
                />
                <p className="font-mono text-[10px] text-neutral-400">
                  Target storefront path: /shop?category={formData.slug || "slug"}
                </p>
              </div>

              {/* Parent Category (2-level rule enforcement) */}
              <div className="space-y-1.5">
                <label className="font-mono text-xs uppercase font-bold text-on-surface">
                  Parent Category
                </label>
                <select
                  disabled={hasSubcategories}
                  value={hasSubcategories ? "" : formData.parentCategory}
                  onChange={(e) =>
                    setFormData((prev) => ({ ...prev, parentCategory: e.target.value }))
                  }
                  className="w-full px-3.5 py-2.5 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg focus:outline-none focus:border-primary text-on-surface font-mono uppercase disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <option value="">None (Top-Level Root Category)</option>
                  {validParentOptions.map((opt) => (
                    <option key={opt._id} value={opt._id}>
                      {opt.name} {opt.status !== "ACTIVE" ? "(Inactive)" : ""}
                    </option>
                  ))}
                </select>
                {hasSubcategories && (
                  <p className="font-mono text-[10px] text-amber-600 dark:text-amber-400">
                    This category has subcategories and must remain a root category (maximum 2 levels).
                  </p>
                )}
              </div>

              {/* Category Image URL + Media Upload + Focal Point */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="category-image-url"
                    className="font-mono text-xs uppercase font-bold text-on-surface"
                  >
                    Category Image URL
                  </label>
                  <button
                    type="button"
                    disabled={uploadingImage}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-outline-variant/60 bg-surface hover:border-neutral-900 text-on-surface font-mono text-[11px] font-bold uppercase tracking-wider transition-transform active:scale-[0.97] disabled:opacity-50 cursor-pointer"
                  >
                    {uploadingImage ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {uploadingImage
                        ? `Uploading${uploadProgress !== null ? ` ${uploadProgress}%` : "..."}`
                        : "Upload Image"}
                    </span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/jpg,image/png,image/webp"
                    onChange={handleCategoryImageUpload}
                    className="hidden"
                    aria-label="Upload category image file"
                  />
                </div>

                <input
                  id="category-image-url"
                  type="text"
                  placeholder="https://images.unsplash.com/... or /images/..."
                  value={formData.image}
                  onChange={(e) => {
                    setUploadError("");
                    setFormData((prev) => ({ ...prev, image: e.target.value }));
                  }}
                  className="w-full px-3.5 py-2.5 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg focus:outline-none focus:border-primary text-on-surface"
                />

                {uploadError && (
                  <div
                    role="alert"
                    className="p-2.5 bg-red-50 text-red-700 border border-red-200 rounded-lg text-[11px] font-mono flex items-start gap-2"
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-600" />
                    <span>{uploadError}</span>
                  </div>
                )}

                {formData.image && (
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px] text-neutral-400">Thumbnail Preview:</span>
                    <CategoryThumbnail
                      src={formData.image}
                      alt={formData.name || "Preview"}
                      focusX={formData.imageFocusX}
                      focusY={formData.imageFocusY}
                      zoom={formData.imageZoom}
                    />
                  </div>
                )}

                <CategoryFocalPointPicker
                  src={formData.image}
                  name={formData.name}
                  focusX={formData.imageFocusX}
                  focusY={formData.imageFocusY}
                  zoom={formData.imageZoom}
                  onChange={(nextX, nextY, nextZoom) =>
                    setFormData((prev) => ({
                      ...prev,
                      imageFocusX: nextX,
                      imageFocusY: nextY,
                      imageZoom: nextZoom,
                    }))
                  }
                />
              </div>

              {/* Description */}
              <div className="space-y-1.5">
                <label className="font-mono text-xs uppercase font-bold text-on-surface">
                  Description
                </label>
                <textarea
                  rows={2}
                  placeholder="Editorial menswear collection details..."
                  value={formData.description}
                  onChange={(e) =>
                    setFormData((prev) => ({ ...prev, description: e.target.value }))
                  }
                  className="w-full px-3.5 py-2 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg focus:outline-none focus:border-primary text-on-surface resize-none"
                />
              </div>

              {/* Display Order & Status */}
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div className="space-y-1.5">
                  <label className="font-mono text-xs uppercase font-bold text-on-surface">
                    Display Order
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={formData.displayOrder}
                    onChange={(e) =>
                      setFormData((prev) => ({
                        ...prev,
                        displayOrder: Math.max(0, parseInt(e.target.value, 10) || 0),
                      }))
                    }
                    className="w-full px-3.5 py-2.5 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg focus:outline-none focus:border-primary text-on-surface font-mono"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="font-mono text-xs uppercase font-bold text-on-surface">
                    Status
                  </label>
                  <select
                    value={formData.status}
                    onChange={(e) =>
                      setFormData((prev) => ({
                        ...prev,
                        status: e.target.value as "ACTIVE" | "INACTIVE",
                      }))
                    }
                    className="w-full px-3.5 py-2.5 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg focus:outline-none focus:border-primary text-on-surface font-mono uppercase"
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="INACTIVE">INACTIVE</option>
                  </select>
                </div>
              </div>

              {/* Actions Footer */}
              <div className="pt-6 mt-auto border-t border-outline-variant/20 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={handleCloseDrawer}
                  disabled={saving}
                  className="px-4 py-2.5 font-mono text-xs uppercase font-bold text-neutral-500 hover:text-on-surface rounded-lg transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || uploadingImage}
                  className="px-5 py-2.5 bg-primary text-white font-mono text-xs uppercase font-bold tracking-wider rounded-lg hover:bg-primary/90 transition-transform active:scale-95 disabled:opacity-50 cursor-pointer flex items-center gap-2"
                >
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{saving ? "Saving..." : editingCategory ? "Update Category" : "Create Category"}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─── 6. Accessible Delete Confirmation Dialog ───────────────────── */}
      {categoryToDelete && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200"
          onClick={() => {
            if (!deleting) setCategoryToDelete(null);
          }}
        >
          <div
            className="w-full max-w-md bg-surface-container-lowest rounded-2xl p-6 shadow-2xl border border-outline-variant/30 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-red-100 dark:bg-red-950/50 text-red-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 id="delete-dialog-title" className="font-headline-sm text-base font-bold text-on-surface">
                  Delete Category?
                </h3>
                <p className="font-mono text-xs text-neutral-500">
                  {categoryToDelete.name} (/{categoryToDelete.slug})
                </p>
              </div>
            </div>

            <p className="text-xs text-on-surface-variant font-body-sm leading-relaxed">
              Are you sure you want to delete this category? This action cannot be undone. If products or subcategories belong to this category, deletion will be blocked by database safeguards.
            </p>

            {deleteError && (
              <div
                role="alert"
                className="p-3 bg-red-50 text-red-700 border border-red-200 rounded-lg text-xs font-mono flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <span>{deleteError}</span>
              </div>
            )}

            <div className="pt-2 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setCategoryToDelete(null)}
                className="px-4 py-2 font-mono text-xs uppercase font-bold text-neutral-500 hover:text-on-surface rounded-lg transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="px-4 py-2 bg-error text-white font-mono text-xs uppercase font-bold tracking-wider rounded-lg hover:bg-error/90 transition-transform active:scale-95 disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{deleting ? "Deleting..." : "Delete Category"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
