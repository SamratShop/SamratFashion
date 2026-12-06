"use client";

import { Suspense, useEffect, useState, useCallback, useRef } from "react";
import { api } from "@/lib/api";
import {
  ADMIN_UNREAD_EVENT,
  markAdminSectionSeen,
  type AdminUnreadCounts,
} from "@/lib/adminUnread";
import { useRouter, useSearchParams } from "next/navigation";
import Image from "next/image";
import { PDFDocument } from "pdf-lib";
import { AdminStatusBadge } from "@/components/admin/AdminStatusBadge";
import { AdminCreateOrderModal } from "@/components/admin/AdminCreateOrderModal";
import { isOrderArchivable } from "@/lib/orderArchive";
import { fetchAdminPermissions, can, canManage, type AdminPermissionsData } from "@/lib/adminPermissions";

interface OrderItem {
  _id?: string;
  productName?: string;
  productImage?: string;
  selectedSize?: string;
  selectedColor?: string;
  quantity?: number;
  unitPrice?: number;
  lineTotal?: number;
  isCustomized?: boolean;
  approvalStatus?: string;
  cancelledAt?: string;
  cancellationSource?: string;
  productId?: {
    _id?: string;
    name?: string;
    slug?: string;
    images?: string[];
  };
}
interface FinancialSummary {
  originalPaid: number;
  activeOrderTotal: number;
  refundInitiated: number;
  refundSettled: number;
  refundPending: number;
  refundFailed: number;
  hasPendingRefund: boolean;
  hasFailedRefund: boolean;
}


interface Order {
  _id: string;
  orderNumber: string;
  userId?: { name?: string; email?: string; phone?: string };
  shippingAddress?: {
    fullName?: string;
    phone?: string;
    city?: string;
    state?: string;
    postalCode?: string;
  };
  total: number;
  initialTotal?: number;
  subtotal: number;
  discount: number;
  shipping: number;
  status: string;
  paymentStatus: string;
  refundedAmount?: number;
  partiallyCancelled?: boolean;
  cancelledAt?: string;
  cancellationSource?: string;
  financialSummary?: FinancialSummary;
  cancellationOperations?: Array<{ refundAmount?: number }>;
  createdAt: string;
  isArchived?: boolean;
  archivedAt?: string;
  items: OrderItem[];
}

const STATUS_TABS = [
  { id: "ALL", label: "All Orders", status: "" },
  { id: "CONFIRMED", label: "Needs Fulfillment", status: "CONFIRMED" },
  { id: "PROCESSING", label: "Processing", status: "PROCESSING" },
  { id: "SHIPPED", label: "Shipped", status: "SHIPPED" },
  { id: "DELIVERED", label: "Delivered", status: "DELIVERED" },
  { id: "CANCELLED", label: "Cancelled", status: "CANCELLED" },
  { id: "RETURNS", label: "Returns", status: "RETURN_REQUESTED" },
  { id: "ARCHIVED", label: "Archived", status: "__ARCHIVED__" },
];

interface OrdersSummary {
  totalOrders: number;
  todayOrders: number;
  processingOrders: number;
  awaitingPaymentOrders: number;
  shippedOrders: number;
  paidOrders: number;
  cancelledOrders: number;
  expiredOrders: number;
  archivedOrders: number;
  archivableOrders: number;
}

const STATUS_OPTIONS = ["", "PENDING", "CONFIRMED", "PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED", "EXPIRED", "RETURN_REQUESTED", "RETURNED"];
const PAYMENT_OPTIONS = ["", "PAID", "PENDING", "FAILED", "REFUNDED"];
const PAYMENT_LABELS: Record<string, string> = {
  "": "All Payments",
  PAID: "Paid Only",
  PENDING: "Pending",
  FAILED: "Failed",
  REFUNDED: "Refunded",
};
const EXPORT_RANGES = [
  { value: "today", label: "Today" },
  { value: "3d", label: "Last 3 days" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "all", label: "All time" },
];

const MAX_BULK_LIMIT = 50;
const BLOCKED_PICKUP_STATUSES = [
  "PICKED_UP",
  "SHIPPED",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "NDR",
  "RTO",
  "CANCELLED",
];

function getIstTodayDateString(): string {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  return new Date(Date.now() + istOffsetMs).toISOString().slice(0, 10);
}

async function extractBlobErrorMessage(err: unknown, fallback: string): Promise<string> {
  if (err && typeof err === "object" && "response" in err) {
    const data = (err as { response?: { data?: unknown } }).response?.data;
    if (data instanceof Blob) {
      try {
        const parsed = JSON.parse(await data.text());
        if (parsed?.message && typeof parsed.message === "string") return parsed.message;
      } catch {
        // ignore non-JSON
      }
    } else if (data && typeof data === "object" && "message" in data) {
      const msg = (data as { message?: unknown }).message;
      if (typeof msg === "string" && msg.trim()) return msg;
    }
  }
  return getApiErrorMessage(err, fallback);
}

function triggerPdfDownload(bytes: Uint8Array, filename: string): void {
  const blob = new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => window.URL.revokeObjectURL(url), 60000);
}

function toDateInputValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
function getApiErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === "object" && "response" in error) {
    const res = (error as { response?: unknown }).response;
    if (res && typeof res === "object" && "data" in res) {
      const data = (res as { data?: unknown }).data;
      if (data && typeof data === "object" && "message" in data) {
        const msg = (data as { message?: unknown }).message;
        if (typeof msg === "string" && msg.trim()) return msg;
      }
    }
  }
  return fallback;
}
function OrderThumbnail({ src, name, size = 32 }: { src?: string; name?: string; size?: number }) {
  const [hasError, setHasError] = useState(false);
  const isUsable = src && !hasError && !src.includes("example.com");

  if (!isUsable) {
    return (
      <div className={`${size === 40 ? "w-10 h-10 rounded-lg" : "w-8 h-8 rounded-md"} bg-surface-container border border-outline-variant/30 flex items-center justify-center text-outline shrink-0`}>
        <span className="material-symbols-outlined text-[16px]">checkroom</span>
      </div>
    );
  }

  return (
    <Image
      src={src}
      alt={name || "Product"}
      width={size}
      height={size}
      unoptimized
      onError={() => setHasError(true)}
      className={`${size === 40 ? "w-10 h-10 rounded-lg" : "w-8 h-8 rounded-md"} object-cover border border-outline-variant/30 shrink-0 bg-surface-container`}
    />
  );
}



export function formatOrderPaymentBadge(order: {
  paymentStatus: string;
  refundedAmount?: number;
  total: number;
  financialSummary?: { refundSettled?: number; hasPendingRefund?: boolean; refundPending?: number };
}): { label: string; className: string } {
  const hasPending = Boolean(order.financialSummary?.hasPendingRefund || (order.financialSummary?.refundPending ?? 0) > 0);
  const refunded = order.refundedAmount ?? order.financialSummary?.refundSettled ?? 0;

  if (hasPending && refunded < order.total) {
    return {
      label: refunded > 0 ? "PARTIALLY REFUNDED" : "REFUND PROCESSING",
      className: "bg-amber-50 text-amber-900 border border-amber-300 dark:bg-amber-950/40 dark:text-amber-300",
    };
  }

  if (order.paymentStatus === "PAID" || order.paymentStatus === "REFUNDED" || order.paymentStatus === "PARTIALLY_REFUNDED") {
    if (refunded >= order.total && order.total > 0 && !hasPending) {
      return {
        label: "REFUNDED",
        className: "bg-indigo-50 text-indigo-700 border border-indigo-200",
      };
    }
    if (refunded > 0 && refunded < order.total) {
      return {
        label: `PAID (₹${refunded.toLocaleString("en-IN")} refunded)`,
        className: "bg-amber-50 text-amber-900 border border-amber-300 dark:bg-amber-950/40 dark:text-amber-300",
      };
    }
  }

  const color =
    order.paymentStatus === "PAID"
      ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
      : order.paymentStatus === "FAILED"
      ? "bg-rose-50 text-rose-700 border border-rose-200"
      : order.paymentStatus === "PENDING"
      ? "bg-amber-50 text-amber-700 border border-amber-200"
      : order.paymentStatus === "REFUNDED"
      ? "bg-indigo-50 text-indigo-700 border border-indigo-200"
      : "bg-neutral-100 text-neutral-700 border border-neutral-200";

  return {
    label: order.paymentStatus,
    className: color,
  };
}

function isOrderRowUnread(
  order: Order,
  statusFilter: string,
  ordersCutoff: string | null | undefined,
  cancelCutoff: string | null | undefined
): boolean {
  if (statusFilter === "CANCELLED") {
    if (cancelCutoff === undefined) return false;
    const cancelTimestamps: number[] = [];
    if (order.cancellationSource === "CUSTOMER" && order.cancelledAt) {
      cancelTimestamps.push(new Date(order.cancelledAt).getTime());
    }
    if (Array.isArray(order.items)) {
      for (const it of order.items) {
        if (it.cancellationSource === "CUSTOMER" && it.cancelledAt) {
          cancelTimestamps.push(new Date(it.cancelledAt).getTime());
        }
      }
    }
    const valid = cancelTimestamps.filter((t) => !Number.isNaN(t));
    if (valid.length === 0) return false;
    const latestCancelMs = Math.max(...valid);
    const cutoffMs = cancelCutoff
      ? new Date(cancelCutoff).getTime()
      : Date.now() - 7 * 24 * 60 * 60 * 1000;
    return latestCancelMs > cutoffMs;
  }

  if (ordersCutoff === undefined) return false;
  if (
    order.status === "EXPIRED" ||
    order.status === "CANCELLED" ||
    order.paymentStatus === "FAILED"
  ) {
    return false;
  }
  const createdMs = new Date(order.createdAt).getTime();
  if (Number.isNaN(createdMs)) return false;

  if (ordersCutoff === null) {
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return (
      createdMs >= sevenDaysAgo &&
      ["PENDING", "CONFIRMED", "PROCESSING"].includes(order.status)
    );
  }

  return createdMs > new Date(ordersCutoff).getTime();
}

function AdminOrdersContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlSearch = searchParams.get("search") ?? "";
  const urlPaymentStatus = searchParams.get("paymentStatus") ?? "";
  const urlStatus = searchParams.get("status") ?? "";
  const urlArchived = searchParams.get("archived") === "true";
  const prevUrlSearchRef = useRef<string | null>(null);

  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [paymentFilter, setPaymentFilter] = useState("");
  const [archivedOnly, setArchivedOnly] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [urlSynced, setUrlSynced] = useState(false);
  const [unreadOrdersTab, setUnreadOrdersTab] = useState(0);
  const [unreadCancellationsTab, setUnreadCancellationsTab] = useState(0);
  const [ordersUnreadCutoff, setOrdersUnreadCutoff] = useState<string | null | undefined>(undefined);
  const [cancelUnreadCutoff, setCancelUnreadCutoff] = useState<string | null | undefined>(undefined);
  const [perms, setPerms] = useState<AdminPermissionsData | null>(null);
  const [isCreateOrderOpen, setIsCreateOrderOpen] = useState(false);

  useEffect(() => {
    fetchAdminPermissions().then(setPerms).catch(() => {});
  }, []);

  const canManageOrders = canManage(perms, "orders");
  const markedSectionsRef = useRef<{ orders: boolean; cancellations: boolean }>({
    orders: false,
    cancellations: false,
  });

  useEffect(() => {
    if (urlPaymentStatus && PAYMENT_OPTIONS.includes(urlPaymentStatus.toUpperCase())) {
      setPaymentFilter(urlPaymentStatus.toUpperCase());
    }
    if (urlStatus && STATUS_OPTIONS.includes(urlStatus.toUpperCase())) {
      setStatusFilter(urlStatus.toUpperCase());
    }
    if (urlArchived) {
      setArchivedOnly(true);
    }
    if (prevUrlSearchRef.current !== urlSearch) {
      prevUrlSearchRef.current = urlSearch;
      setSearch(urlSearch);
      setDebouncedSearch(urlSearch);
      setPage(1);
    }
    setUrlSynced(true);
  }, [urlPaymentStatus, urlStatus, urlSearch, urlArchived]);

  useEffect(() => {
    const handleUnreadUpdate = (event: Event) => {
      const detail = (event as CustomEvent<AdminUnreadCounts>).detail;
      if (detail) {
        setUnreadOrdersTab(detail.unreadOrders);
        setUnreadCancellationsTab(detail.unreadCancellations);
      }
    };
    window.addEventListener(ADMIN_UNREAD_EVENT, handleUnreadUpdate);
    return () => window.removeEventListener(ADMIN_UNREAD_EVENT, handleUnreadUpdate);
  }, []);

  useEffect(() => {
    if (!urlSynced) return;
    if (statusFilter === "CANCELLED") {
      if (!markedSectionsRef.current.cancellations) {
        markedSectionsRef.current.cancellations = true;
        markAdminSectionSeen("cancellations").then((res) => {
          if (res) {
            setCancelUnreadCutoff(res.previousSeenAt);
            setUnreadOrdersTab(res.unread.unreadOrders);
            setUnreadCancellationsTab(res.unread.unreadCancellations);
          }
        });
      }
    } else if (!markedSectionsRef.current.orders) {
      markedSectionsRef.current.orders = true;
      markAdminSectionSeen("orders").then((res) => {
        if (res) {
          setOrdersUnreadCutoff(res.previousSeenAt);
          setUnreadOrdersTab(res.unread.unreadOrders);
          setUnreadCancellationsTab(res.unread.unreadCancellations);
        }
      });
    }
  }, [urlSynced, statusFilter]);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportStatus, setExportStatus] = useState("");
  const [exportPayment, setExportPayment] = useState("");
  const [exportingRange, setExportingRange] = useState<string | null>(null);
  const [customStart, setCustomStart] = useState(() => toDateInputValue(new Date()));
  const [customEnd, setCustomEnd] = useState(() => toDateInputValue(new Date()));

  const [summary, setSummary] = useState<OrdersSummary>({
    totalOrders: 0,
    todayOrders: 0,
    processingOrders: 0,
    awaitingPaymentOrders: 0,
    shippedOrders: 0,
    paidOrders: 0,
    cancelledOrders: 0,
    expiredOrders: 0,
    archivedOrders: 0,
    archivableOrders: 0,
  });
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [bulkUpdating, setBulkUpdating] = useState(false);
  const [archivingBusy, setArchivingBusy] = useState(false);
  const [bulkLogisticsRunning, setBulkLogisticsRunning] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<string>("");
  const [bulkPickupDate, setBulkPickupDate] = useState<string>("");
  const [bulkPickupResults, setBulkPickupResults] = useState<
    Array<{ orderId: string; orderNumber?: string; pickupId: string }>
  >([]);
  const [bulkSuccessMsg, setBulkSuccessMsg] = useState("");

  const statusMenuRef = useRef<HTMLDivElement>(null);
  const paymentMenuRef = useRef<HTMLDivElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const [bulkFailures, setBulkFailures] = useState<Array<{ orderId: string; orderNumber?: string; reason: string }>>([]);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Click-outside & Escape key handlers for dropdown popovers
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (statusMenuRef.current && !statusMenuRef.current.contains(target)) {
        setStatusOpen(false);
      }
      if (paymentMenuRef.current && !paymentMenuRef.current.contains(target)) {
        setPaymentOpen(false);
      }
      if (exportMenuRef.current && !exportMenuRef.current.contains(target)) {
        setExportOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setStatusOpen(false);
        setPaymentOpen(false);
        setExportOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 400);
    return () => clearTimeout(handler);
  }, [search]);

  const fetchOrders = useCallback(async () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setLoading(true);
    try {
      const params: Record<string, string | number> = { page, limit: 10 };
      if (debouncedSearch) params.search = debouncedSearch;
      if (statusFilter) params.status = statusFilter;
      if (paymentFilter) params.paymentStatus = paymentFilter;
      if (archivedOnly) params.archived = "true";

      const response = await api.get("/admin/orders", {
        params,
        signal: controller.signal,
      });
      setOrders(response.data.data.items);
      setTotalPages(response.data.data.totalPages);
      setTotal(response.data.data.total || 0);
      if (response.data.data.summary) {
        const s = response.data.data.summary;
        setSummary({
          totalOrders: s.totalOrders ?? 0,
          todayOrders: s.todayOrders ?? 0,
          processingOrders: s.processingOrders ?? 0,
          awaitingPaymentOrders: s.awaitingPaymentOrders ?? 0,
          shippedOrders: s.shippedOrders ?? 0,
          paidOrders: s.paidOrders ?? 0,
          cancelledOrders: s.cancelledOrders ?? 0,
          expiredOrders: s.expiredOrders ?? 0,
          archivedOrders: s.archivedOrders ?? 0,
          archivableOrders: s.archivableOrders ?? 0,
        });
      }
    } catch (err: unknown) {
      if (err && typeof err === "object" && "name" in err && (err as { name?: string }).name === "CanceledError") {
        return; // Ignore aborted requests
      }
      setError(getApiErrorMessage(err, "Failed to load orders"));
    } finally {
      setLoading(false);
    }
  }, [page, debouncedSearch, statusFilter, paymentFilter, archivedOnly]);

  useEffect(() => {
    if (!urlSynced) return;
    fetchOrders();
  }, [fetchOrders, urlSynced]);

  useEffect(() => {
    const handleFocus = () => fetchOrders();
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [fetchOrders]);

  const handleExport = useCallback(async (range: string) => {
    setExportOpen(false);
    setStatusOpen(false);
    setPaymentOpen(false);
    setExportingRange(range);
    setError("");

    try {
      const params: Record<string, string> = { range };
      if (debouncedSearch) params.search = debouncedSearch;
      if (exportStatus) params.status = exportStatus;
      if (exportPayment) params.paymentStatus = exportPayment;
      if (archivedOnly) params.archived = "true";
      if (range === "custom") {
        params.startDate = customStart;
        params.endDate = customEnd;
      }

      const response = await api.get("/admin/orders/export/pdf", {
        params,
        responseType: "blob",
        timeout: 60000,
      });

      const blob = new Blob([response.data], { type: "application/pdf" });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `orders-report-${toDateInputValue(new Date())}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err: unknown) {
      let message = "Failed to export orders";
      if (err && typeof err === "object" && "response" in err) {
        const res = (err as { response?: unknown }).response;
        const data = res && typeof res === "object" && "data" in res ? (res as { data?: unknown }).data : null;
        if (data instanceof Blob) {
          try {
            const text = await data.text();
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === "object" && "message" in parsed && typeof parsed.message === "string") {
              message = parsed.message;
            }
          } catch {
            // Keep default message
          }
        }
      }
      setError(message);
    } finally {
      setExportingRange(null);
    }
  }, [debouncedSearch, exportStatus, exportPayment, customStart, customEnd, archivedOnly]);

  const handleBulkStatusUpdate = async (newStatus: string) => {
    if (selectedOrderIds.length === 0) return;
    try {
      setBulkUpdating(true);
      setError("");
      setBulkFailures([]);
      const res = await api.patch("/admin/orders/bulk-status", {
        orderIds: selectedOrderIds,
        status: newStatus,
      });
      const data = res.data?.data;
      if (data?.rejectedCount && data.rejectedCount > 0) {
        setBulkFailures(data.failures || []);
      }
      if (data?.updatedCount && data.updatedCount > 0) {
        setBulkSuccessMsg(`Updated ${data.updatedCount} order(s) to ${newStatus}`);
      } else {
        setBulkSuccessMsg("");
      }
      setSelectedOrderIds([]);
      await fetchOrders();
      setTimeout(() => setBulkSuccessMsg(""), 5000);
    } catch (err: unknown) {
      setError(getApiErrorMessage(err, "Failed to update selected orders"));
    } finally {
      setBulkUpdating(false);
    }
  };

  const handleArchiveOrders = useCallback(async (targetIds: string[], archived: boolean) => {
    if (targetIds.length === 0) return;
    try {
      setArchivingBusy(true);
      setError("");
      setBulkFailures([]);
      const res = await api.patch("/admin/orders/bulk-archive", {
        orderIds: targetIds,
        archived,
      });
      const data = res.data?.data;
      if (data?.rejectedCount && data.rejectedCount > 0) {
        setBulkFailures(data.failures || []);
      }
      if (data?.updatedCount && data.updatedCount > 0) {
        setBulkSuccessMsg(
          archived
            ? `Moved ${data.updatedCount} order(s) to Archived.`
            : `Restored ${data.updatedCount} order(s) from Archived.`
        );
      } else {
        setBulkSuccessMsg("");
      }
      setSelectedOrderIds((prev) => prev.filter((id) => !targetIds.includes(id)));
      await fetchOrders();
      setTimeout(() => setBulkSuccessMsg(""), 5000);
    } catch (err: unknown) {
      setError(
        getApiErrorMessage(
          err,
          archived ? "Failed to archive selected orders" : "Failed to restore selected orders"
        )
      );
    } finally {
      setArchivingBusy(false);
    }
  }, [fetchOrders]);

  const handleArchiveAllExpired = useCallback(async () => {
    try {
      setArchivingBusy(true);
      setError("");
      setBulkFailures([]);
      const res = await api.patch("/admin/orders/archive-expired");
      const archivedCount = res.data?.data?.archivedCount ?? 0;
      if (archivedCount > 0) {
        setBulkSuccessMsg(`Moved ${archivedCount} failed/expired order(s) to Archived.`);
      } else {
        setBulkSuccessMsg("No failed or expired orders to archive.");
      }
      setSelectedOrderIds([]);
      await fetchOrders();
      setTimeout(() => setBulkSuccessMsg(""), 5000);
    } catch (err: unknown) {
      setError(getApiErrorMessage(err, "Failed to archive failed/expired orders"));
    } finally {
      setArchivingBusy(false);
    }
  }, [fetchOrders]);

  const resolveOrderNumber = (orderId: string): string | undefined =>
    orders.find((o) => o._id === orderId)?.orderNumber;

  const runBulkPdfMerge = async (kind: "labels" | "packing-slips") => {
    if (selectedOrderIds.length === 0 || selectedOrderIds.length > MAX_BULK_LIMIT) return;

    setBulkLogisticsRunning(true);
    setError("");
    setBulkFailures([]);
    setBulkPickupResults([]);
    setBulkSuccessMsg("");

    const totalCount = selectedOrderIds.length;
    const failures: Array<{ orderId: string; orderNumber?: string; reason: string }> = [];
    const succeededIds: string[] = [];

    try {
      const mergedPdf = await PDFDocument.create();

      for (let i = 0; i < totalCount; i++) {
        const orderId = selectedOrderIds[i];
        const orderNumber = resolveOrderNumber(orderId);
        setBulkProgress(
          `${kind === "labels" ? "Labelling" : "Packing slip"} ${i + 1} of ${totalCount}…`
        );

        try {
          let pdfRes;
          if (kind === "labels") {
            const shipRes = await api.get(`/admin/orders/${orderId}/shipment`);
            const shipment = shipRes.data?.data;
            if (!shipment || !(shipment.awbNumber || shipment.trackingNumber)) {
              failures.push({
                orderId,
                orderNumber,
                reason: "No shipment / AWB found for this order",
              });
              continue;
            }
            pdfRes = await api.get(`/admin/orders/${orderId}/shipment/label`, {
              params: shipment.provider === "nimbuspost" ? undefined : { size: "4x6" },
              responseType: "blob",
            });
          } else {
            pdfRes = await api.get(`/admin/orders/${orderId}/fulfillment/packing-slip`, {
              responseType: "blob",
            });
          }

          const blob =
            pdfRes.data instanceof Blob
              ? pdfRes.data
              : new Blob([pdfRes.data], { type: "application/pdf" });
          const contentType =
            (pdfRes.headers?.["content-type"] as string) || blob.type || "";
          const isPdf =
            contentType.toLowerCase().includes("application/pdf") ||
            blob.type.toLowerCase().includes("application/pdf");

          if (!isPdf || blob.size === 0) {
            let reason = `Failed to download ${kind === "labels" ? "label" : "packing slip"}`;
            try {
              const parsed = JSON.parse(await blob.text());
              if (parsed?.message) reason = parsed.message;
            } catch {
              // ignore non-JSON
            }
            failures.push({ orderId, orderNumber, reason });
            continue;
          }

          const srcDoc = await PDFDocument.load(await blob.arrayBuffer());
          const copiedPages = await mergedPdf.copyPages(srcDoc, srcDoc.getPageIndices());
          copiedPages.forEach((p) => mergedPdf.addPage(p));
          succeededIds.push(orderId);
        } catch (err: unknown) {
          const reason = await extractBlobErrorMessage(
            err,
            kind === "labels" ? "Failed to fetch shipping label" : "Failed to fetch packing slip"
          );
          failures.push({ orderId, orderNumber, reason });
        }
      }

      if (succeededIds.length > 0) {
        const mergedBytes = await mergedPdf.save();
        const dateTag = getIstTodayDateString();
        const filename =
          kind === "labels"
            ? `shipping-labels-${dateTag}.pdf`
            : `packing-slips-${dateTag}.pdf`;
        triggerPdfDownload(mergedBytes, filename);
      }

      const noun = kind === "labels" ? "shipping label" : "packing slip";
      if (failures.length === 0) {
        setSelectedOrderIds([]);
        setBulkSuccessMsg(
          `Downloaded merged ${noun} PDF for ${succeededIds.length} order(s).`
        );
      } else {
        setSelectedOrderIds(failures.map((f) => f.orderId));
        setBulkFailures(failures);
        if (succeededIds.length > 0) {
          setBulkSuccessMsg(
            `Downloaded merged ${noun} PDF for ${succeededIds.length} order(s); ${failures.length} failed/skipped.`
          );
        }
      }
    } catch (err: unknown) {
      setError(getApiErrorMessage(err, "Bulk PDF generation failed"));
    } finally {
      setBulkLogisticsRunning(false);
      setBulkProgress("");
    }
  };

  const handleBulkSchedulePickup = async () => {
    if (selectedOrderIds.length === 0 || selectedOrderIds.length > MAX_BULK_LIMIT) return;

    const trimmedDate = bulkPickupDate.trim();
    if (trimmedDate) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) {
        setError("Pickup date must be a valid date in YYYY-MM-DD format.");
        return;
      }
      if (trimmedDate < getIstTodayDateString()) {
        setError("Pickup date cannot be in the past.");
        return;
      }
    }

    setBulkLogisticsRunning(true);
    setError("");
    setBulkFailures([]);
    setBulkPickupResults([]);
    setBulkSuccessMsg("");

    const totalCount = selectedOrderIds.length;
    const failures: Array<{ orderId: string; orderNumber?: string; reason: string }> = [];
    const scheduled: Array<{ orderId: string; orderNumber?: string; pickupId: string }> = [];

    try {
      for (let i = 0; i < totalCount; i++) {
        const orderId = selectedOrderIds[i];
        const orderNumber = resolveOrderNumber(orderId);
        setBulkProgress(`Scheduling pickup ${i + 1} of ${totalCount}…`);

        try {
          const shipRes = await api.get(`/admin/orders/${orderId}/shipment`);
          const shipment = shipRes.data?.data;
          if (!shipment) {
            failures.push({ orderId, orderNumber, reason: "No shipment found" });
            continue;
          }
          if (shipment.provider === "manual") {
            failures.push({
              orderId,
              orderNumber,
              reason: "Manual shipment (pickup scheduling is only for integrated couriers)",
            });
            continue;
          }
          if (BLOCKED_PICKUP_STATUSES.includes(shipment.status)) {
            failures.push({
              orderId,
              orderNumber,
              reason: `Cannot schedule pickup in ${shipment.status} status`,
            });
            continue;
          }

          const payload = trimmedDate ? { pickupDate: trimmedDate } : {};
          const res = await api.post(`/admin/orders/${orderId}/shipment/pickup`, payload);
          const pickupId = res.data?.data?.pickupId || "Scheduled";
          scheduled.push({ orderId, orderNumber, pickupId });
        } catch (err: unknown) {
          const reason = getApiErrorMessage(err, "Failed to schedule pickup");
          failures.push({ orderId, orderNumber, reason });
        }
      }

      setBulkPickupResults(scheduled);
      if (scheduled.length > 0) {
        await fetchOrders();
      }

      if (failures.length === 0) {
        setSelectedOrderIds([]);
        setBulkSuccessMsg(`Scheduled pickup for ${scheduled.length} order(s).`);
      } else {
        setSelectedOrderIds(failures.map((f) => f.orderId));
        setBulkFailures(failures);
        if (scheduled.length > 0) {
          setBulkSuccessMsg(
            `Scheduled pickup for ${scheduled.length} order(s); ${failures.length} skipped/failed.`
          );
        }
      }
    } finally {
      setBulkLogisticsRunning(false);
      setBulkProgress("");
    }
  };

  const toggleSelectAll = () => {
    if (orders.length > 0 && selectedOrderIds.length === orders.length) {
      setSelectedOrderIds([]);
    } else {
      setSelectedOrderIds(orders.map((o) => o._id));
    }
  };

  const toggleSelectOrder = (id: string, e?: React.SyntheticEvent) => {
    if (e) e.stopPropagation();
    if (selectedOrderIds.includes(id)) {
      setSelectedOrderIds(selectedOrderIds.filter((item) => item !== id));
    } else {
      setSelectedOrderIds([...selectedOrderIds, id]);
    }
  };


  const isBulkBusy = bulkUpdating || bulkLogisticsRunning || archivingBusy;
  const exceedsBulkLimit = selectedOrderIds.length > MAX_BULK_LIMIT;
  const selectedArchivableIds = selectedOrderIds.filter((id) => {
    const ord = orders.find((o) => o._id === id);
    return ord ? isOrderArchivable(ord) : false;
  });
  const archivableOnPage = orders.filter((o) => isOrderArchivable(o));

  return (
    <div className="flex flex-col gap-5">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-headline-lg text-2xl font-bold text-on-background">Orders</h1>
          <p className="font-body-md text-sm text-on-surface-variant max-w-2xl mt-0.5">
            Manage customer orders, track payments, update fulfillment stages, and monitor delivery logistics.
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap justify-start md:justify-end">
          {canManageOrders && can(perms, "canPlaceAssistedOrders") && (
            <button
              type="button"
              onClick={() => setIsCreateOrderOpen(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-primary text-on-primary text-xs font-bold rounded-lg hover:opacity-90 transition-[opacity,transform] duration-150 ease-out active:scale-[0.97] shadow-xs cursor-pointer"
            >
              <span className="material-symbols-outlined text-[17px]">add_shopping_cart</span>
              <span>Place Order</span>
            </button>
          )}
          {/* Export Dropdown */}
          <div className="relative" ref={exportMenuRef}>
            <button
              onClick={() => {
                const nextOpen = !exportOpen;
                if (nextOpen) {
                  setExportStatus(statusFilter);
                  setExportPayment(paymentFilter);
                }
                setExportOpen(nextOpen);
                setStatusOpen(false);
                setPaymentOpen(false);
              }}
              disabled={!!exportingRange}
              className="flex items-center gap-1.5 px-3.5 py-2 border border-outline-variant/60 text-on-surface text-xs font-bold rounded-lg hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] disabled:opacity-60 disabled:cursor-not-allowed shadow-xs cursor-pointer"
              aria-haspopup="menu"
              aria-expanded={exportOpen}
            >
              <span className="material-symbols-outlined text-[17px] text-primary">picture_as_pdf</span>
              {exportingRange ? "Exporting..." : "Export PDF"}
              <span className="material-symbols-outlined text-[16px] text-on-surface-variant">keyboard_arrow_down</span>
            </button>

            {exportOpen && (
              <div
                className="absolute left-0 md:left-auto md:right-0 top-full mt-1.5 bg-surface-container-lowest border border-outline-variant/30 rounded-xl shadow-[0_12px_40px_rgba(15,23,42,0.12)] z-30 w-[calc(100vw-1.75rem)] max-w-[300px] sm:w-[280px] max-h-[75vh] overflow-y-auto sm:max-h-none p-1 origin-top-left md:origin-top-right transition-[opacity,transform] duration-150 ease-out"
                role="menu"
              >
                <div className="p-2.5 border-b border-outline-variant/20 space-y-2">
                  <p className="font-mono text-[10px] uppercase font-bold tracking-wider text-outline">
                    Export filters (starting from page filters)
                  </p>
                  <label className="block text-[11px] text-on-surface-variant">
                    Status
                    <select
                      value={exportStatus}
                      onChange={(e) => setExportStatus(e.target.value)}
                      className="mt-1 w-full px-2 py-1.5 bg-surface-container-low border border-outline-variant/30 rounded-md text-on-surface text-xs focus:outline-none focus:border-primary"
                    >
                      {STATUS_OPTIONS.map((s) => (
                        <option key={s || "ALL"} value={s}>
                          {s || "All Statuses"}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[11px] text-on-surface-variant">
                    Payment
                    <select
                      value={exportPayment}
                      onChange={(e) => setExportPayment(e.target.value)}
                      className="mt-1 w-full px-2 py-1.5 bg-surface-container-low border border-outline-variant/30 rounded-md text-on-surface text-xs focus:outline-none focus:border-primary"
                    >
                      {PAYMENT_OPTIONS.map((p) => (
                        <option key={p || "ALL"} value={p}>
                          {PAYMENT_LABELS[p] ?? p}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="px-3 pt-2.5 pb-1 font-mono text-[10px] uppercase font-bold tracking-wider text-outline">
                  Export by date range
                </div>
                {EXPORT_RANGES.map((range) => (
                  <button
                    key={range.value}
                    onClick={() => handleExport(range.value)}
                    className="w-full text-left px-3 py-2 text-xs text-on-surface hover:bg-surface-container rounded-lg transition-colors font-medium"
                    role="menuitem"
                  >
                    {range.label}
                  </button>
                ))}

                <div className="border-t border-outline-variant/20 p-2.5 mt-1 space-y-2">
                  <p className="font-mono text-[10px] uppercase font-bold tracking-wider text-outline">
                    Custom range
                  </p>
                  <label className="block text-[11px] text-on-surface-variant">
                    From
                    <input
                      type="date"
                      value={customStart}
                      max={customEnd}
                      onChange={(e) => setCustomStart(e.target.value)}
                      className="mt-1 w-full px-2 py-1.5 bg-surface-container-low border border-outline-variant/30 rounded-md text-on-surface text-xs focus:outline-none focus:border-primary"
                    />
                  </label>
                  <label className="block text-[11px] text-on-surface-variant">
                    To
                    <input
                      type="date"
                      value={customEnd}
                      min={customStart}
                      onChange={(e) => setCustomEnd(e.target.value)}
                      className="mt-1 w-full px-2 py-1.5 bg-surface-container-low border border-outline-variant/30 rounded-md text-on-surface text-xs focus:outline-none focus:border-primary"
                    />
                  </label>
                  <button
                    onClick={() => handleExport("custom")}
                    disabled={!customStart || !customEnd}
                    className="w-full mt-1 px-3 py-1.5 bg-primary text-on-primary rounded-lg text-xs font-bold disabled:opacity-50 disabled:cursor-not-allowed hover:opacity-90 transition-opacity"
                  >
                    Download Range PDF
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            onClick={() => fetchOrders()}
            className="flex items-center gap-1.5 px-3.5 py-2 border border-outline-variant/60 text-on-surface text-xs font-bold rounded-lg hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] shadow-xs cursor-pointer"
          >
            <span className="material-symbols-outlined text-[17px] text-on-surface-variant">refresh</span>
            Refresh
          </button>
        </div>
      </div>

      {/* Interactive KPI Summary Cards Row */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <button
          type="button"
          onClick={() => { setArchivedOnly(false); setStatusFilter(""); setPaymentFilter(""); setPage(1); }}
          className={`text-left bg-surface-container-lowest border rounded-xl p-3.5 flex flex-col justify-between shadow-xs transition-all ${
            !archivedOnly && statusFilter === "" && paymentFilter === ""
              ? "border-primary ring-2 ring-primary/20 bg-primary/[0.02]"
              : "border-outline-variant/30 hover:border-outline-variant hover:shadow-sm"
          }`}
        >
          <div className="flex items-center justify-between text-on-surface-variant mb-1.5">
            <span className="font-mono text-[10px] font-bold tracking-wider uppercase">Total Orders</span>
            <span className="material-symbols-outlined text-[18px] text-primary">shopping_bag</span>
          </div>
          <div>
            <span className="text-2xl font-bold font-mono text-on-surface tabular-nums block">{summary.totalOrders}</span>
            <span className="text-[10px] font-mono text-on-surface-variant tabular-nums block mt-0.5">
              {summary.paidOrders} Paid · {summary.cancelledOrders + summary.expiredOrders} Cancelled/Expired
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setArchivedOnly(false); setPaymentFilter(prev => prev === "PAID" ? "" : "PAID"); setPage(1); }}
          className={`text-left bg-surface-container-lowest border rounded-xl p-3.5 flex flex-col justify-between shadow-xs transition-all ${
            !archivedOnly && paymentFilter === "PAID"
              ? "border-emerald-600 ring-2 ring-emerald-500/20 bg-emerald-500/[0.04]"
              : "border-outline-variant/30 hover:border-emerald-300 hover:shadow-sm"
          }`}
        >
          <div className="flex items-center justify-between text-on-surface-variant mb-1.5">
            <span className="font-mono text-[10px] font-bold tracking-wider uppercase text-emerald-700">Paid Orders</span>
            <span className="material-symbols-outlined text-[18px] text-emerald-600">payments</span>
          </div>
          <span className="text-2xl font-bold font-mono text-emerald-900 tabular-nums">{summary.paidOrders}</span>
        </button>

        <button
          type="button"
          onClick={() => { setArchivedOnly(false); setStatusFilter("PROCESSING"); setPage(1); }}
          className={`text-left bg-surface-container-lowest border rounded-xl p-3.5 flex flex-col justify-between shadow-xs transition-all ${
            !archivedOnly && statusFilter === "PROCESSING"
              ? "border-purple-600 ring-2 ring-purple-500/20 bg-purple-500/[0.04]"
              : "border-outline-variant/30 hover:border-purple-300 hover:shadow-sm"
          }`}
        >
          <div className="flex items-center justify-between text-on-surface-variant mb-1.5">
            <span className="font-mono text-[10px] font-bold tracking-wider uppercase text-purple-700">Processing</span>
            <span className="material-symbols-outlined text-[18px] text-purple-600">sync</span>
          </div>
          <span className="text-2xl font-bold font-mono text-purple-900">{summary.processingOrders}</span>
        </button>

        <button
          type="button"
          onClick={() => { setArchivedOnly(false); setPaymentFilter(prev => prev === "PENDING" ? "" : "PENDING"); setPage(1); }}
          className={`text-left bg-surface-container-lowest border rounded-xl p-3.5 flex flex-col justify-between shadow-xs transition-all ${
            !archivedOnly && paymentFilter === "PENDING"
              ? "border-amber-500 ring-2 ring-amber-500/20 bg-amber-500/[0.04]"
              : "border-outline-variant/30 hover:border-amber-300 hover:shadow-sm"
          }`}
        >
          <div className="flex items-center justify-between text-on-surface-variant mb-1.5">
            <span className="font-mono text-[10px] font-bold tracking-wider uppercase text-amber-700">Awaiting Payment</span>
            <span className="material-symbols-outlined text-[18px] text-amber-600">pending_actions</span>
          </div>
          <span className="text-2xl font-bold font-mono text-amber-900">{summary.awaitingPaymentOrders}</span>
        </button>

        <button
          type="button"
          onClick={() => { setArchivedOnly(false); setStatusFilter(prev => prev === "SHIPPED" ? "" : "SHIPPED"); setPage(1); }}
          className={`text-left bg-surface-container-lowest border rounded-xl p-3.5 flex flex-col justify-between shadow-xs transition-all ${
            !archivedOnly && statusFilter === "SHIPPED"
              ? "border-blue-600 ring-2 ring-blue-500/20 bg-blue-500/[0.04]"
              : "border-outline-variant/30 hover:border-blue-300 hover:shadow-sm"
          }`}
        >
          <div className="flex items-center justify-between text-on-surface-variant mb-1.5">
            <span className="font-mono text-[10px] font-bold tracking-wider uppercase text-blue-700">Shipped</span>
            <span className="material-symbols-outlined text-[18px] text-blue-600">local_shipping</span>
          </div>
          <span className="text-2xl font-bold font-mono text-blue-900">{summary.shippedOrders}</span>
        </button>

        <button
          type="button"
          onClick={() => { setArchivedOnly(false); setStatusFilter(prev => prev === "CONFIRMED" ? "" : "CONFIRMED"); setPage(1); }}
          className={`text-left bg-surface-container-lowest border rounded-xl p-3.5 flex flex-col justify-between shadow-xs transition-all ${
            !archivedOnly && statusFilter === "CONFIRMED"
              ? "border-sky-600 ring-2 ring-sky-500/20 bg-sky-500/[0.04]"
              : "border-outline-variant/30 hover:border-sky-300 hover:shadow-sm"
          }`}
        >
          <div className="flex items-center justify-between text-on-surface-variant mb-1.5">
            <span className="font-mono text-[10px] font-bold tracking-wider uppercase text-sky-700">Today's Orders</span>
            <span className="material-symbols-outlined text-[18px] text-sky-600">today</span>
          </div>
          <span className="text-2xl font-bold font-mono text-sky-900">{summary.todayOrders}</span>
        </button>
      </div>

      {error && (
        <div className="text-error bg-error-container/20 border border-error/30 p-3.5 rounded-xl text-xs font-semibold flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-[18px]">error_outline</span>
            <span>{error}</span>
          </div>
          <button onClick={() => setError("")} className="hover:opacity-70">
            <span className="material-symbols-outlined text-[16px]">close</span>
          </button>
        </div>
      )}

      {bulkSuccessMsg && (
        <div className="bg-emerald-50 text-emerald-800 border border-emerald-200 p-3.5 rounded-xl text-xs font-bold flex items-center justify-between gap-2 animate-fadeIn shadow-xs">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-[18px] text-emerald-600">check_circle</span>
            <span>{bulkSuccessMsg}</span>
          </div>
          <button onClick={() => setBulkSuccessMsg("")} className="hover:opacity-70">
            <span className="material-symbols-outlined text-[16px]">close</span>
          </button>
        </div>
      )}
      {bulkPickupResults.length > 0 && (
        <div className="bg-emerald-50 text-emerald-900 border border-emerald-300 p-3.5 rounded-xl text-xs space-y-1.5 shadow-xs animate-fadeIn">
          <div className="flex items-center justify-between font-bold text-emerald-800">
            <span className="flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[17px]">event_available</span>
              Scheduled pickup for {bulkPickupResults.length} order(s):
            </span>
            <button onClick={() => setBulkPickupResults([])} className="hover:opacity-70">
              <span className="material-symbols-outlined text-[16px]">close</span>
            </button>
          </div>
          <ul className="list-disc list-inside space-y-0.5 text-emerald-900/90 pl-1 font-mono text-[11px]">
            {bulkPickupResults.map((s) => (
              <li key={s.orderId}>
                <strong>#{s.orderNumber || s.orderId}</strong>: Pickup ID {s.pickupId}
              </li>
            ))}
          </ul>
        </div>
      )}
      {bulkFailures.length > 0 && (
        <div className="bg-amber-50 text-amber-900 border border-amber-300 p-3.5 rounded-xl text-xs space-y-1.5 shadow-xs animate-fadeIn">
          <div className="flex items-center justify-between font-bold text-amber-800">
            <span className="flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[17px]">warning</span>
              {bulkFailures.length} order(s) could not be processed:
            </span>
            <button onClick={() => setBulkFailures([])} className="hover:opacity-70">
              <span className="material-symbols-outlined text-[16px]">close</span>
            </button>
          </div>
          <ul className="list-disc list-inside space-y-0.5 text-amber-900/90 pl-1">
            {bulkFailures.map((f) => (
              <li key={f.orderId}>
                <strong>#{f.orderNumber || f.orderId}</strong>: {f.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Bulk Selection Toolbar */}
      {selectedOrderIds.length > 0 && (
        <div className="bg-primary/[0.04] border border-primary/25 p-3 rounded-xl flex flex-col gap-2.5 text-sm shadow-xs animate-fadeIn">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="font-mono text-xs font-bold text-primary px-2.5 py-1 bg-primary/10 rounded-md tabular-nums">
                {selectedOrderIds.length} order{selectedOrderIds.length > 1 ? "s" : ""} selected
              </span>
              <button
                onClick={() => setSelectedOrderIds([])}
                disabled={isBulkBusy}
                className="text-xs text-on-surface-variant hover:text-on-surface underline font-medium disabled:opacity-50"
              >
                Clear Selection
              </button>
              {bulkProgress && (
                <span className="inline-flex items-center gap-1.5 text-xs font-mono font-bold text-primary">
                  <span className="material-symbols-outlined text-[15px] animate-spin">sync</span>
                  <span>{bulkProgress}</span>
                </span>
              )}
            </div>
            {canManageOrders && can(perms, "canPlaceAssistedOrders") && (
            <div className="flex items-center gap-2 flex-wrap">
              {archivedOnly ? (
                <button
                  type="button"
                  onClick={() => handleArchiveOrders(selectedOrderIds, false)}
                  disabled={isBulkBusy}
                  className="px-3 py-1.5 bg-surface-container-lowest border border-outline-variant/60 rounded-lg font-mono text-xs font-bold text-on-surface hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] flex items-center gap-1.5 disabled:opacity-50 shadow-2xs cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px] text-primary">unarchive</span>
                  Restore Selected ({selectedOrderIds.length})
                </button>
              ) : (
                <>
                  <button
                    onClick={() => handleBulkStatusUpdate("CONFIRMED")}
                    disabled={isBulkBusy}
                    className="px-3 py-1.5 bg-surface-container-lowest border border-outline-variant/60 rounded-lg font-mono text-xs font-bold text-on-surface hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] flex items-center gap-1.5 disabled:opacity-50 shadow-2xs cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px] text-sky-600">check_circle</span>
                    Mark Confirmed
                  </button>
                  <button
                    onClick={() => handleBulkStatusUpdate("PROCESSING")}
                    disabled={isBulkBusy}
                    className="px-3 py-1.5 bg-surface-container-lowest border border-outline-variant/60 rounded-lg font-mono text-xs font-bold text-on-surface hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] flex items-center gap-1.5 disabled:opacity-50 shadow-2xs cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px] text-purple-600">sync</span>
                    Mark Processing
                  </button>

                  <button
                    type="button"
                    onClick={() => handleArchiveOrders(selectedArchivableIds, true)}
                    disabled={isBulkBusy || selectedArchivableIds.length === 0}
                    title={
                      selectedArchivableIds.length === 0
                        ? "Select failed, expired, or unpaid cancelled orders to archive"
                        : `Move ${selectedArchivableIds.length} failed/expired order(s) to Archived`
                    }
                    className="px-3 py-1.5 bg-surface-container-lowest border border-outline-variant/60 rounded-lg font-mono text-xs font-bold text-on-surface hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed shadow-2xs cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px] text-on-surface-variant">archive</span>
                    Archive Failed ({selectedArchivableIds.length})
                  </button>

                  <div className="h-5 w-px bg-outline-variant/40 hidden sm:block mx-0.5" />

                  <button
                    type="button"
                    onClick={() => runBulkPdfMerge("labels")}
                    disabled={isBulkBusy || exceedsBulkLimit}
                    title={
                      exceedsBulkLimit
                        ? `Maximum ${MAX_BULK_LIMIT} orders allowed for bulk logistics`
                        : "Download merged shipping labels PDF for selected orders"
                    }
                    className="px-3 py-1.5 bg-surface-container-lowest border border-outline-variant/60 rounded-lg font-mono text-xs font-bold text-on-surface hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed shadow-2xs cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px] text-primary">label</span>
                    Bulk Print Labels
                  </button>
                  <button
                    type="button"
                    onClick={() => runBulkPdfMerge("packing-slips")}
                    disabled={isBulkBusy || exceedsBulkLimit}
                    title={
                      exceedsBulkLimit
                        ? `Maximum ${MAX_BULK_LIMIT} orders allowed for bulk logistics`
                        : "Download merged packing slips PDF for selected orders"
                    }
                    className="px-3 py-1.5 bg-surface-container-lowest border border-outline-variant/60 rounded-lg font-mono text-xs font-bold text-on-surface hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed shadow-2xs cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px] text-primary">description</span>
                    Bulk Packing Slips
                  </button>

                  <div className="flex items-center gap-1.5">
                    <input
                      type="date"
                      value={bulkPickupDate}
                      min={getIstTodayDateString()}
                      onChange={(e) => setBulkPickupDate(e.target.value)}
                      disabled={isBulkBusy || exceedsBulkLimit}
                      aria-label="Optional pickup date"
                      title="Optional pickup date (leave blank for courier default)"
                      className="px-2 py-1 bg-surface-container-lowest border border-outline-variant/60 rounded-lg font-mono text-[11px] text-on-surface focus:outline-none focus:border-primary disabled:opacity-50"
                    />
                    <button
                      type="button"
                      onClick={handleBulkSchedulePickup}
                      disabled={isBulkBusy || exceedsBulkLimit}
                      title={
                        exceedsBulkLimit
                          ? `Maximum ${MAX_BULK_LIMIT} orders allowed for bulk logistics`
                          : "Schedule courier pickup for eligible selected orders"
                      }
                      className="px-3 py-1.5 bg-primary text-on-primary rounded-lg font-mono text-xs font-bold hover:opacity-90 transition-[opacity,transform] duration-150 ease-out active:scale-[0.97] flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed shadow-2xs cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[15px]">event_available</span>
                      Bulk Schedule Pickup
                    </button>
                  </div>
                </>
              )}
            </div>
            )}
          </div>

          {exceedsBulkLimit && (
            <p className="text-xs font-mono font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[15px]">warning</span>
              <span>
                Bulk logistics actions are limited to {MAX_BULK_LIMIT} orders at a time ({selectedOrderIds.length} selected). Deselect some orders to continue.
              </span>
            </p>
          )}
        </div>
      )}

      {/* 1-Click Status Navigation Tabs */}
      <div className="flex items-center gap-1 overflow-x-auto pb-1 border-b border-outline-variant/20 scrollbar-none">
        {STATUS_TABS.map((tab) => {
          const isArchivedTab = tab.id === "ARCHIVED";
          const isActive = isArchivedTab
            ? archivedOnly
            : !archivedOnly && statusFilter === tab.status;
          const tabUnread =
            tab.id === "ALL"
              ? unreadOrdersTab
              : tab.id === "CANCELLED"
                ? unreadCancellationsTab
                : 0;
          const tabCount = isArchivedTab ? summary.archivedOrders : tabUnread;
          return (
            <button
              key={tab.id}
              onClick={() => {
                if (isArchivedTab) {
                  setArchivedOnly(true);
                  setStatusFilter("");
                  setPaymentFilter("");
                } else {
                  setArchivedOnly(false);
                  setStatusFilter(tab.status);
                }
                setSelectedOrderIds([]);
                setPage(1);
              }}
              className={`px-3.5 py-2 text-xs font-bold rounded-lg whitespace-nowrap transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] flex items-center gap-1.5 cursor-pointer ${
                isActive
                  ? "bg-neutral-900 text-white shadow-xs"
                  : "text-on-surface-variant hover:text-on-surface hover:bg-surface-container"
              }`}
            >
              {isArchivedTab && (
                <span className="material-symbols-outlined text-[15px]">inventory_2</span>
              )}
              <span>{tab.label}</span>
              {tabCount > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${
                    isArchivedTab
                      ? isActive
                        ? "bg-white/20 text-white"
                        : "bg-surface-container-high text-on-surface-variant"
                      : tab.id === "CANCELLED"
                        ? isActive
                          ? "bg-rose-400 text-neutral-950"
                          : "bg-rose-100 text-rose-800 border border-rose-300"
                        : isActive
                          ? "bg-emerald-400 text-neutral-950"
                          : "bg-emerald-100 text-emerald-900 border border-emerald-300"
                  }`}
                >
                  {tabCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Table Controls / Filter Toolbar */}
      <div className="flex flex-col md:flex-row gap-3 items-start md:items-center justify-between bg-surface-container-lowest p-3.5 rounded-t-xl border border-outline-variant/20 border-b-0">
        {/* Full-Text Search across Order ID, Customer Name, Email, Phone, and City */}
        <div className="w-full md:w-auto flex-1 max-w-md relative">
          <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-outline text-[18px]">search</span>
          <input
            className="w-full pl-9 pr-4 py-2 bg-surface-container-low border border-outline-variant/30 rounded-lg focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary text-xs font-medium text-on-surface transition-all placeholder:text-outline"
            placeholder="Search Order #, Name, Email, Phone, City..."
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              onClick={() => setSearch("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-outline hover:text-on-surface"
            >
              <span className="material-symbols-outlined text-[16px]">close</span>
            </button>
          )}
        </div>

        {/* Filter Controls */}
        <div className="w-full md:w-auto flex flex-wrap gap-2 items-center">
          {/* Status Dropdown */}
          <div className="relative" ref={statusMenuRef}>
            <button
              onClick={() => { setStatusOpen(!statusOpen); setPaymentOpen(false); setExportOpen(false); }}
              className="flex items-center gap-1.5 px-3 py-2 bg-surface-container-low border border-outline-variant/30 rounded-lg text-xs font-bold text-on-surface-variant hover:bg-surface-container transition-colors whitespace-nowrap"
              aria-haspopup="menu"
              aria-expanded={statusOpen}
            >
              Status: {statusFilter || "All"}
              <span className="material-symbols-outlined text-[16px]">keyboard_arrow_down</span>
            </button>
            {statusOpen && (
              <div className="absolute top-full right-0 mt-1 bg-surface-container-lowest border border-outline-variant/30 rounded-xl shadow-[0_12px_40px_rgba(15,23,42,0.12)] z-30 py-1 min-w-[170px]">
                {STATUS_OPTIONS.map((s) => (
                  <button
                    key={s}
                    className={`w-full text-left px-3.5 py-1.5 text-xs font-medium hover:bg-surface-container transition-colors ${
                      statusFilter === s ? "text-primary font-bold bg-primary/5" : "text-on-surface"
                    }`}
                    onClick={() => { setStatusFilter(s); setStatusOpen(false); setPage(1); }}
                  >
                    {s || "All Statuses"}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Payment Dropdown */}
          <div className="relative" ref={paymentMenuRef}>
            <button
              onClick={() => { setPaymentOpen(!paymentOpen); setStatusOpen(false); setExportOpen(false); }}
              className="flex items-center gap-1.5 px-3 py-2 bg-surface-container-low border border-outline-variant/30 rounded-lg text-xs font-bold text-on-surface-variant hover:bg-surface-container transition-colors whitespace-nowrap"
              aria-haspopup="menu"
              aria-expanded={paymentOpen}
            >
              Payment: {paymentFilter || "All"}
              <span className="material-symbols-outlined text-[16px]">keyboard_arrow_down</span>
            </button>
            {paymentOpen && (
              <div className="absolute top-full right-0 mt-1 bg-surface-container-lowest border border-outline-variant/30 rounded-xl shadow-[0_12px_40px_rgba(15,23,42,0.12)] z-30 py-1 min-w-[150px]">
                {PAYMENT_OPTIONS.map((p) => (
                  <button
                    key={p}
                    className={`w-full text-left px-3.5 py-1.5 text-xs font-medium hover:bg-surface-container transition-colors ${
                      paymentFilter === p ? "text-primary font-bold bg-primary/5" : "text-on-surface"
                    }`}
                    onClick={() => { setPaymentFilter(p); setPaymentOpen(false); setPage(1); }}
                  >
                    {p || "All Payments"}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Quick 1-click Archive Failed/Expired button across all pages or current page */}
          {canManageOrders && !archivedOnly && summary.archivableOrders > archivableOnPage.length ? (
            <button
              type="button"
              disabled={archivingBusy}
              onClick={handleArchiveAllExpired}
              title={`Move all ${summary.archivableOrders} failed/expired orders across all pages to Archived`}
              className="flex items-center gap-1.5 px-3 py-2 bg-surface-container-low border border-outline-variant/40 rounded-lg text-xs font-bold text-on-surface hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] whitespace-nowrap disabled:opacity-50 cursor-pointer tabular-nums"
            >
              <span className="material-symbols-outlined text-[16px] text-on-surface-variant">archive</span>
              <span>Archive All Failed ({summary.archivableOrders})</span>
            </button>
          ) : canManageOrders && !archivedOnly && archivableOnPage.length > 0 ? (
            <button
              type="button"
              disabled={archivingBusy}
              onClick={() => handleArchiveOrders(archivableOnPage.map((o) => o._id), true)}
              title="Move failed, expired, or unpaid cancelled orders on this page to Archived"
              className="flex items-center gap-1.5 px-3 py-2 bg-surface-container-low border border-outline-variant/40 rounded-lg text-xs font-bold text-on-surface hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] whitespace-nowrap disabled:opacity-50 cursor-pointer tabular-nums"
            >
              <span className="material-symbols-outlined text-[16px] text-on-surface-variant">archive</span>
              <span>Archive Failed ({archivableOnPage.length})</span>
            </button>
          ) : null}

          {/* Clear Filters Button */}
          {(statusFilter || paymentFilter || search || archivedOnly) && (
            <button
              onClick={() => { setArchivedOnly(false); setStatusFilter(""); setPaymentFilter(""); setSearch(""); setPage(1); }}
              className="p-2 border border-outline-variant/40 rounded-lg text-on-surface-variant hover:bg-surface-container transition-colors"
              title="Clear all filters"
            >
              <span className="material-symbols-outlined text-[17px]">filter_list_off</span>
            </button>
          )}
        </div>
      </div>

      {/* Data Table Container */}
      <div className="bg-surface-container-lowest border border-outline-variant/20 rounded-b-xl overflow-hidden relative shadow-xs">
        {/* Mobile View */}
        <div className="block md:hidden divide-y divide-outline-variant/20 p-3 space-y-3">
          {loading ? (
            <div className="py-12 text-center text-xs font-mono text-neutral-400">Loading orders...</div>
          ) : orders.length === 0 ? (
            <div className="py-12 text-center text-xs text-neutral-500 font-mono">No orders found</div>
          ) : (
            orders.map((order) => {
              const firstItem = order.items?.[0];
              const hasCustomPrint = order.items?.some((i) => i.isCustomized);
              const isUnreadRow = isOrderRowUnread(
                order,
                statusFilter,
                ordersUnreadCutoff,
                cancelUnreadCutoff
              );
              return (
                <div
                  key={order._id}
                  role="button"
                  tabIndex={0}
                  onClick={() => router.push(`/admin/orders/${order._id}`)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      router.push(`/admin/orders/${order._id}`);
                    }
                  }}
                  className={`bg-surface border rounded-xl p-3.5 space-y-2.5 shadow-2xs cursor-pointer hover:border-primary focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary transition-colors ${
                    isUnreadRow
                      ? statusFilter === "CANCELLED"
                        ? "border-rose-300 bg-rose-50/20"
                        : "border-emerald-300 bg-emerald-50/20"
                      : "border-outline-variant/30"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {isUnreadRow && (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide shrink-0 ${
                            statusFilter === "CANCELLED"
                              ? "bg-rose-600 text-white"
                              : "bg-emerald-600 text-white"
                          }`}
                        >
                          New
                        </span>
                      )}
                      <span className="font-mono text-xs font-bold text-primary truncate">#{order.orderNumber}</span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap justify-end">
                      {hasCustomPrint && (
                        <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-purple-100 text-purple-800 border border-purple-200">
                          CUSTOM
                        </span>
                      )}
                      {(() => {
                        const pBadge = formatOrderPaymentBadge(order);
                        return (
                          <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold ${pBadge.className}`}>
                            {pBadge.label}
                          </span>
                        );
                      })()}
                      {order.partiallyCancelled && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-100 text-amber-800 border border-amber-300">
                          PARTIAL
                        </span>
                      )}
                      <AdminStatusBadge status={order.status} />
                    </div>
                  </div>

                  <div className="flex items-start justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <OrderThumbnail src={firstItem?.productImage} name={firstItem?.productName} size={40} />
                      <div className="min-w-0">
                        <p className="font-semibold text-on-surface truncate">{order.userId?.name || order.shippingAddress?.fullName || "Customer"}</p>
                        <p className="text-[11px] text-on-surface-variant truncate font-mono">
                          {order.shippingAddress?.city ? `${order.shippingAddress.city} · ` : ""}{order.userId?.email || order.shippingAddress?.phone || "—"}
                        </p>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono font-bold text-sm text-neutral-900">₹{order.total.toLocaleString("en-IN")}</p>
                      {order.financialSummary && order.financialSummary.originalPaid !== order.total ? (
                        <span className="block text-[10px] text-neutral-500 font-mono">
                          Paid: ₹{order.financialSummary.originalPaid.toLocaleString("en-IN")}
                        </span>
                      ) : order.partiallyCancelled && order.initialTotal && order.initialTotal > order.total ? (
                        <span className="block text-[10px] text-neutral-500 font-mono">
                          Orig: ₹{order.initialTotal.toLocaleString("en-IN")}
                        </span>
                      ) : null}
                      {order.financialSummary?.refundSettled ? (
                        <span className="block text-[10px] text-emerald-700 font-mono">
                          -₹{order.financialSummary.refundSettled} settled
                        </span>
                      ) : null}
                      <span className="text-[10px] text-neutral-500 font-mono">{order.items?.length || 0} item{(order.items?.length || 0) > 1 ? "s" : ""}</span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-1 border-t border-outline-variant/15 text-[11px] font-mono text-neutral-500">
                    <span>{new Date(order.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</span>
                    <div className="flex items-center gap-3">
                      {canManageOrders && archivedOnly ? (
                        <button
                          type="button"
                          disabled={archivingBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleArchiveOrders([order._id], false);
                          }}
                          className="text-on-surface font-bold inline-flex items-center gap-1 hover:underline disabled:opacity-50 cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[14px]">unarchive</span>
                          <span>Restore</span>
                        </button>
                      ) : canManageOrders && isOrderArchivable(order) ? (
                        <button
                          type="button"
                          disabled={archivingBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleArchiveOrders([order._id], true);
                          }}
                          className="text-on-surface-variant font-bold inline-flex items-center gap-1 hover:text-on-surface disabled:opacity-50 cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[14px]">archive</span>
                          <span>Archive</span>
                        </button>
                      ) : null}
                      <span className="text-primary font-bold inline-flex items-center gap-1">
                        <span>Manage</span>
                        <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
                      </span>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Data Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-surface-container-lowest border-b border-outline-variant/20">
                <th className="py-3 px-4 w-10">
                  <input
                    type="checkbox"
                    checked={orders.length > 0 && selectedOrderIds.length === orders.length}
                    onChange={toggleSelectAll}
                    className="rounded border-outline-variant text-primary focus:ring-primary cursor-pointer"
                  />
                </th>
                <th className="py-3 px-4 font-mono text-[11px] uppercase font-bold text-outline tracking-wider whitespace-nowrap">Order</th>
                <th className="py-3 px-4 font-mono text-[11px] uppercase font-bold text-outline tracking-wider whitespace-nowrap">Items</th>
                <th className="py-3 px-4 font-mono text-[11px] uppercase font-bold text-outline tracking-wider whitespace-nowrap">Customer</th>
                <th className="py-3 px-4 font-mono text-[11px] uppercase font-bold text-outline tracking-wider whitespace-nowrap text-right">Amount</th>
                <th className="py-3 px-4 font-mono text-[11px] uppercase font-bold text-outline tracking-wider whitespace-nowrap text-center">Payment</th>
                <th className="py-3 px-4 font-mono text-[11px] uppercase font-bold text-outline tracking-wider whitespace-nowrap text-center">Status</th>
                <th className="py-3 px-4 font-mono text-[11px] uppercase font-bold text-outline tracking-wider whitespace-nowrap w-16"></th>
              </tr>
            </thead>
            <tbody className="text-xs text-on-surface">
              {loading ? (
                <>
                  {[1, 2, 3, 4, 5].map((i) => (
                    <tr key={i} className="border-b border-outline-variant/10">
                      {[1, 2, 3, 4, 5, 6, 7, 8].map((j) => (
                        <td key={j} className="py-3.5 px-4">
                          <div className="h-4 bg-surface-container-low rounded animate-pulse" />
                        </td>
                      ))}
                    </tr>
                  ))}
                </>
              ) : orders.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-16 px-4">
                    <div className="flex flex-col items-center gap-2.5 text-center">
                      <span className="material-symbols-outlined text-outline text-[44px]">inbox</span>
                      <span className="font-semibold text-sm text-on-surface-variant">
                        {archivedOnly ? "No archived orders" : "No orders match your filters"}
                      </span>
                      {(search || statusFilter || paymentFilter || archivedOnly) && (
                        <button
                          onClick={() => { setArchivedOnly(false); setSearch(""); setStatusFilter(""); setPaymentFilter(""); }}
                          className="font-mono text-xs text-primary hover:underline font-bold"
                        >
                          {archivedOnly ? "Back to All Orders" : "Clear all filters"}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                orders.map((order) => {
                  const firstItem = order.items?.[0];
                  const hasCustomPrint = order.items?.some((i) => i.isCustomized);
                  const isUnreadRow = isOrderRowUnread(
                    order,
                    statusFilter,
                    ordersUnreadCutoff,
                    cancelUnreadCutoff
                  );
                  return (
                    <tr
                      key={order._id}
                      tabIndex={0}
                      onClick={() => router.push(`/admin/orders/${order._id}`)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          router.push(`/admin/orders/${order._id}`);
                        }
                      }}
                      className={`hover:bg-surface-container-low transition-colors cursor-pointer group border-b border-outline-variant/10 focus:outline-none focus:bg-surface-container-low focus:ring-2 focus:ring-inset focus:ring-primary ${
                        isUnreadRow
                          ? statusFilter === "CANCELLED"
                            ? "bg-rose-50/25"
                            : "bg-emerald-50/20"
                          : ""
                      }`}
                    >
                      <td
                        className="py-3 px-4"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={selectedOrderIds.includes(order._id)}
                          onChange={(e) => toggleSelectOrder(order._id, e)}
                          className="rounded border-outline-variant text-primary focus:ring-primary cursor-pointer"
                        />
                      </td>

                      {/* Order Number & Placed Date */}
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5">
                          {isUnreadRow && (
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                                statusFilter === "CANCELLED"
                                  ? "bg-rose-600 text-white"
                                  : "bg-emerald-600 text-white"
                              }`}
                            >
                              New
                            </span>
                          )}
                          <span className="font-mono text-xs font-bold text-primary group-hover:underline">
                            #{order.orderNumber}
                          </span>
                        </div>
                        <div className="text-[11px] text-outline font-mono mt-0.5">
                          {new Date(order.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                          <span className="mx-1">·</span>
                          {new Date(order.createdAt).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}
                        </div>
                      </td>

                      {/* Items with Thumbnail Preview & Custom Print Badge */}
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2.5 max-w-[220px]">
                          <OrderThumbnail src={firstItem?.productImage} name={firstItem?.productName} size={32} />
                          <div className="min-w-0">
                            <p className="font-medium text-xs text-on-surface truncate">
                              {firstItem?.productName || "Product"}
                            </p>
                            <div className="flex items-center gap-1.5 mt-0.5">
                              <span className="text-[10px] text-outline font-mono">
                                {order.items?.length || 0} item{(order.items?.length || 0) > 1 ? "s" : ""}
                              </span>
                              {hasCustomPrint && (
                                <span className="px-1 py-0.2 rounded text-[8px] font-mono font-bold uppercase tracking-wider bg-purple-100 text-purple-800 border border-purple-200">
                                  Custom
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Customer Name, Email & Shipping City */}
                      <td className="py-3 px-4">
                        <div className="font-semibold text-xs text-on-surface">
                          {order.userId?.name || order.shippingAddress?.fullName || "Guest Customer"}
                        </div>
                        <div className="text-[11px] text-on-surface-variant font-mono truncate max-w-[190px]">
                          {order.userId?.email || "—"}
                        </div>
                        <div className="text-[10px] text-outline font-mono flex items-center gap-1 mt-0.5">
                          <span className="material-symbols-outlined text-[12px]">location_on</span>
                          <span>
                            {order.shippingAddress?.city || "—"}{order.shippingAddress?.state ? `, ${order.shippingAddress.state}` : ""}
                            {order.shippingAddress?.phone ? ` · ${order.shippingAddress.phone}` : ""}
                          </span>
                        </div>
                      </td>

                      {/* Amount with Invariant Initial Paid & Refund Transparency */}
                      <td className="py-3 px-4 text-right">
                        <div className="font-mono text-xs font-bold text-neutral-900">
                          ₹{order.total.toLocaleString("en-IN")}
                        </div>
                        {order.financialSummary && order.financialSummary.originalPaid !== order.total ? (
                          <div className="text-[10px] text-neutral-500 font-mono mt-0.5">
                            Paid: ₹{order.financialSummary.originalPaid.toLocaleString("en-IN")}
                          </div>
                        ) : order.partiallyCancelled && order.initialTotal && order.initialTotal > order.total ? (
                          <div className="text-[10px] text-neutral-500 font-mono mt-0.5">
                            Paid: ₹{order.initialTotal.toLocaleString("en-IN")}
                          </div>
                        ) : null}
                        {order.financialSummary && order.financialSummary.refundSettled > 0 ? (
                          <div className="text-[10px] text-emerald-700 font-mono font-medium">
                            -₹{order.financialSummary.refundSettled.toLocaleString("en-IN")} settled
                          </div>
                        ) : null}
                      </td>

                      {/* Payment Status Badge */}
                      <td className="py-3 px-4 text-center">
                        {(() => {
                          const pBadge = formatOrderPaymentBadge(order);
                          return (
                            <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono font-bold ${pBadge.className}`}>
                              {pBadge.label}
                            </span>
                          );
                        })()}
                        {order.financialSummary?.hasPendingRefund ? (
                          <span className="inline-block px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-amber-100 text-amber-800 border border-amber-300 mt-1">
                            REFUND PENDING (₹{order.financialSummary.refundPending})
                          </span>
                        ) : order.status === "CANCELLED" && order.paymentStatus === "PAID" ? (
                          <span className="inline-block px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-amber-100 text-amber-800 border border-amber-300 mt-1">
                            REFUND PENDING
                          </span>
                        ) : order.financialSummary?.hasFailedRefund ? (
                          <span className="inline-block px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-rose-100 text-rose-800 border border-rose-300 mt-1">
                            REFUND FAILED (₹{order.financialSummary.refundFailed})
                          </span>
                        ) : null}
                      </td>

                      {/* Order Status Badge */}
                      <td className="py-3 px-4 text-center">
                        <AdminStatusBadge status={order.status} />
                      </td>

                      {/* Action Archive / Restore / Chevron */}
                      <td
                        className="py-3 px-4 text-right"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1">
                          {canManageOrders && archivedOnly ? (
                            <button
                              type="button"
                              disabled={archivingBusy}
                              onClick={() => handleArchiveOrders([order._id], false)}
                              title="Restore order to active list"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-outline-variant/40 text-[11px] font-mono font-bold text-on-surface hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] disabled:opacity-50 cursor-pointer"
                            >
                              <span className="material-symbols-outlined text-[14px]">unarchive</span>
                              <span>Restore</span>
                            </button>
                          ) : canManageOrders && isOrderArchivable(order) ? (
                            <button
                              type="button"
                              disabled={archivingBusy}
                              onClick={() => handleArchiveOrders([order._id], true)}
                              title="Move failed/expired order to Archived"
                              aria-label={`Archive order #${order.orderNumber}`}
                              className="p-1.5 text-on-surface-variant hover:text-on-surface hover:bg-surface-container rounded-md transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] disabled:opacity-50 cursor-pointer"
                            >
                              <span className="material-symbols-outlined text-[17px]">archive</span>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => router.push(`/admin/orders/${order._id}`)}
                            aria-label={`Open order #${order.orderNumber}`}
                            className="p-1 text-outline hover:text-on-surface hover:bg-surface-container rounded-md transition-colors opacity-0 group-hover:opacity-100 focus:opacity-100 cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[18px]">chevron_right</span>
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

        {/* Pagination */}
        {!loading && totalPages >= 1 && (
          <div className="p-3.5 border-t border-outline-variant/20 flex items-center justify-between bg-surface-container-lowest">
            <span className="font-mono text-xs text-on-surface-variant">
              {total > 0 ? `Showing page ${page} of ${totalPages} (${total} total orders)` : "No orders found"}
            </span>
            <div className="flex items-center gap-1">
              <button
                disabled={page === 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="p-1.5 rounded-md hover:bg-surface-container text-outline transition-colors disabled:opacity-40"
              >
                <span className="material-symbols-outlined text-[18px]">chevron_left</span>
              </button>
              {Array.from({ length: Math.min(totalPages, 5) }, (_, i) => {
                const pageNum = page <= 3 ? i + 1 : page - 2 + i;
                if (pageNum < 1 || pageNum > totalPages) return null;
                return (
                  <button
                    key={pageNum}
                    onClick={() => setPage(pageNum)}
                    className={`w-7 h-7 rounded-md font-mono text-xs font-bold flex items-center justify-center transition-colors ${
                      pageNum === page
                        ? "bg-neutral-900 text-white shadow-2xs"
                        : "hover:bg-surface-container text-on-surface"
                    }`}
                  >
                    {pageNum}
                  </button>
                );
              })}
              <button
                disabled={page === totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="p-1.5 rounded-md hover:bg-surface-container text-outline transition-colors disabled:opacity-40"
              >
                <span className="material-symbols-outlined text-[18px]">chevron_right</span>
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="h-4" />

      <AdminCreateOrderModal
        isOpen={isCreateOrderOpen}
        onClose={() => setIsCreateOrderOpen(false)}
        onCreated={(newOrderId) => {
          setIsCreateOrderOpen(false);
          if (newOrderId) {
            router.push(`/admin/orders/${newOrderId}`);
          } else {
            fetchOrders();
          }
        }}
      />
    </div>
  );
}

export default function AdminOrdersList() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-on-surface-variant">Loading orders...</div>}>
      <AdminOrdersContent />
    </Suspense>
  );
}
