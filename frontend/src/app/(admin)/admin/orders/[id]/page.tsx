"use client";

import { useEffect, useState, use, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import Link from "next/link";
import Image from "next/image";

import { downloadOrViewInvoicePdf } from "@/lib/invoiceHelper";
import { formatCityStatePin, cleanAddressLine } from "@/lib/addressFormat";
import { NimbusPostCourierComparison } from "@/components/admin/NimbusPostCourierComparison";
import { toast } from "sonner";
import { appConfirm, appPrompt } from "@/lib/dialog";
import {
  sortTrackingHistoryNewestFirst,
  getTrackingEventStatusVisual,
  groupTrackingEventsByIstDate,
} from "@/lib/trackingHistory";
import { isOrderArchivable } from "@/lib/orderArchive";
import { buildAdminOrderWhatsAppMessage, type WhatsAppOrderItem } from "@/lib/whatsappOrderMessage";
import { fetchAdminPermissions, can, canManage, type AdminPermissionsData } from "@/lib/adminPermissions";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function istDateInputValue(offsetDays = 0): string {
  const shifted = new Date(Date.now() + IST_OFFSET_MS + offsetDays * DAY_MS);
  return shifted.toISOString().slice(0, 10);
}

function formatIstDateTime(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatIstDateTimeShort(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const d = date.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    timeZone: "Asia/Kolkata",
  });
  const t = date.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Kolkata",
  });
  return `${d}, ${t}`;
}

function formatPhoneNumber(phone?: string): string {
  if (!phone) return "";
  const cleaned = phone.replace(/\D/g, "");
  if (cleaned.length === 10) {
    return `+91 ${cleaned.slice(0, 5)} ${cleaned.slice(5)}`;
  }
  if (cleaned.length === 12 && cleaned.startsWith("91")) {
    const main = cleaned.slice(2);
    return `+91 ${main.slice(0, 5)} ${main.slice(5)}`;
  }
  return phone;
}

function getPhoneLinks(phone?: string): { telDigits: string; waDigits: string } | null {
  if (!phone) return null;
  const rawDigits = phone.replace(/\D/g, "");
  if (!rawDigits) return null;

  let national = rawDigits;
  if (rawDigits.length === 12 && rawDigits.startsWith("91")) {
    national = rawDigits.slice(2);
  } else if (rawDigits.length === 11 && rawDigits.startsWith("0")) {
    national = rawDigits.slice(1);
  }

  const waDigits =
    national.length === 10
      ? `91${national}`
      : rawDigits.startsWith("91")
      ? rawDigits
      : `91${national}`;

  return { telDigits: national, waDigits };
}

function PhoneActionLinks({
  phone,
  orderId,
  orderNumber,
  customerName,
  items,
}: {
  phone?: string;
  orderId?: string;
  orderNumber: string;
  customerName?: string;
  items?: WhatsAppOrderItem[];
}) {
  const links = getPhoneLinks(phone);
  if (!links) return null;
  const waMessage = buildAdminOrderWhatsAppMessage({
    orderId,
    orderNumber,
    customerName,
    items,
  });
  return (
    <span className="inline-flex items-center gap-1.5">
      <a
        href={`tel:${links.telDigits}`}
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-surface-container-high hover:bg-primary/10 text-primary border border-outline-variant/30 text-[11px] font-mono font-semibold transition-[background-color,transform] duration-150 ease-out active:scale-[0.97]"
        title={`Call ${formatPhoneNumber(phone)}`}
      >
        <span className="material-symbols-outlined text-[13px]">call</span>
        <span>Call</span>
      </a>
      <a
        href={`https://wa.me/${links.waDigits}?text=${encodeURIComponent(waMessage)}`}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-950/40 dark:hover:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800 text-[11px] font-mono font-semibold transition-[background-color,transform] duration-150 ease-out active:scale-[0.97]"
        title={`WhatsApp ${formatPhoneNumber(phone)}`}
      >
        <span className="material-symbols-outlined text-[13px]">chat</span>
        <span>WhatsApp</span>
      </a>
    </span>
  );
}

function formatStatusLabel(status?: string): string {
  if (!status) return "";
  const customLabels: Record<string, string> = {
    PICKED_UP: "Picked Up",
    HANDED_OVER: "Handed Over",
    READY_TO_SHIP: "Ready to Ship",
    PICKUP_REQUESTED: "Pickup Requested",
    IN_TRANSIT: "In Transit",
    OUT_FOR_DELIVERY: "Out for Delivery",
    QC_PASSED: "QC Passed",
    QC_FAILED: "QC Failed",
    PARTIALLY_CANCELLED: "Partially Cancelled",
    REFUND_PROCESSING: "Refund Processing",
    CONFIRMED: "Confirmed",
    PROCESSING: "Processing",
    SHIPPED: "Shipped",
    DELIVERED: "Delivered",
    CANCELLED: "Cancelled",
    PAID: "Paid",
    PENDING: "Pending",
    UNALLOCATED: "Unallocated",
    ALLOCATED: "Allocated",
    PICKED: "Picked",
    PACKED: "Packed",
  };
  if (customLabels[status.toUpperCase()]) return customLabels[status.toUpperCase()];
  return status
    .toLowerCase()
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function getStatusBadgeClass(status?: string): string {
  switch (status?.toUpperCase()) {
    case "PAID":
    case "DELIVERED":
    case "PROCESSED":
    case "PASSED":
    case "QC_PASSED":
    case "ACTIVE":
      return "bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800";
    case "SHIPPED":
    case "CONFIRMED":
    case "PROCESSING":
    case "AUTHORIZED":
    case "CAPTURED":
      return "bg-blue-50 text-blue-800 border-blue-300 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800";
    case "PICKED_UP":
    case "PICKUP_REQUESTED":
    case "IN_TRANSIT":
    case "OUT_FOR_DELIVERY":
    case "PICKED":
    case "PACKED":
    case "READY_TO_SHIP":
    case "HANDED_OVER":
    case "PENDING":
    case "PARTIALLY_CANCELLED":
    case "PARTIALLY CANCELLED":
    case "NDR":
      return "bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800";
    case "CANCELLED":
    case "FAILED":
    case "QC_FAILED":
    case "RTO":
    case "REFUND_FAILED":
      return "bg-rose-50 text-rose-800 border-rose-300 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800";
    default:
      return "bg-surface-container-high text-on-surface border-outline-variant/30";
  }
}

function getItemVariantImage(item: any): string {
  if (item.productId && typeof item.productId === "object") {
    const variants = item.productId.variants || [];
    const colorNorm = (item.selectedColor || "").trim().toLowerCase();
    const sizeNorm = (item.selectedSize || "").trim().toUpperCase();

    // 1. Try exact match on color and size with image
    const exact = variants.find(
      (v: any) =>
        (v.color || "").trim().toLowerCase() === colorNorm &&
        (v.size || "").trim().toUpperCase() === sizeNorm &&
        v.images &&
        v.images.length > 0
    );
    if (exact?.images?.[0]) return exact.images[0];

    // 2. Try match on color with image
    const colorMatch = variants.find(
      (v: any) =>
        (v.color || "").trim().toLowerCase() === colorNorm &&
        v.images &&
        v.images.length > 0
    );
    if (colorMatch?.images?.[0]) return colorMatch.images[0];
  }
  return item.productImage || "";
}

export default function AdminOrderDetail({ params }: { params: Promise<{ id: string }> }) {
  const unwrappedParams = use(params);
  const orderId = unwrappedParams.id;
  
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [statusLoading, setStatusLoading] = useState(false);
  const [operationAction, setOperationAction] = useState<string | null>(null);
  const [downloadingInvoice, setDownloadingInvoice] = useState(false);
  const [downloadingPackingSlip, setDownloadingPackingSlip] = useState(false);
  const [downloadingLabel, setDownloadingLabel] = useState(false);
  const [labelSize, setLabelSize] = useState<"4x6" | "A4">("4x6");
  const [quickReadyProgress, setQuickReadyProgress] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");

  const [refunds, setRefunds] = useState<any[]>([]);
  const [adminPerms, setAdminPerms] = useState<AdminPermissionsData | null>(null);
  const router = useRouter();
  const opInFlightRef = useRef(false);
  const [shipment, setShipment] = useState<any>(null);
  const [fulfillment, setFulfillment] = useState<any>(null);
  const [inspectItem, setInspectItem] = useState<any | null>(null);
  const [inspectProductData, setInspectProductData] = useState<any | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [isShipmentModalOpen, setIsShipmentModalOpen] = useState(false);
  const [dispatchMode, setDispatchMode] = useState<"PROVIDER" | "MANUAL">("MANUAL");
  const [weightGramsInput, setWeightGramsInput] = useState("500");
  const [lengthCmInput, setLengthCmInput] = useState("30");
  const [widthCmInput, setWidthCmInput] = useState("25");
  const [heightCmInput, setHeightCmInput] = useState("5");
  const [manualCarrierInput, setManualCarrierInput] = useState("Delhivery Express");
  const [manualAwbInput, setManualAwbInput] = useState("");
  const [trackViaNimbusPost, setTrackViaNimbusPost] = useState(true);
  const [syncingPayment, setSyncingPayment] = useState(false);
  const [showManualPayForm, setShowManualPayForm] = useState(false);
  const [manualPayMode, setManualPayMode] = useState<"UPI" | "BANK_TRANSFER" | "CASH" | "RAZORPAY_MANUAL">("UPI");
  const [manualPayRef, setManualPayRef] = useState("");
  const [manualPayNotes, setManualPayNotes] = useState("");
  const [markingPaid, setMarkingPaid] = useState(false);
  const [offlineRefundModal, setOfflineRefundModal] = useState<{
    action: "issue" | "cancel" | "settle";
    refundId?: string;
  } | null>(null);
  const [offlineRefundAmount, setOfflineRefundAmount] = useState("");
  const [offlineRefundReason, setOfflineRefundReason] = useState("");
  const [offlineRefundAlreadyPaid, setOfflineRefundAlreadyPaid] = useState(true);
  const [offlineRefundMode, setOfflineRefundMode] = useState<"UPI" | "BANK_TRANSFER" | "CASH">("UPI");
  const [offlineRefundRef, setOfflineRefundRef] = useState("");
  const [offlineRefundNotes, setOfflineRefundNotes] = useState("");
  const [offlineRefundSubmitting, setOfflineRefundSubmitting] = useState(false);
  const [offlineRefundError, setOfflineRefundError] = useState("");
  const [isInitiateReturnOpen, setIsInitiateReturnOpen] = useState(false);
  const [returnItemQtyMap, setReturnItemQtyMap] = useState<Record<string, number>>({});
  const [returnItemReasonMap, setReturnItemReasonMap] = useState<Record<string, string>>({});
  const [returnAdminNote, setReturnAdminNote] = useState("");
  const [initiatingReturn, setInitiatingReturn] = useState(false);
  const [shipmentModalError, setShipmentModalError] = useState("");
  const [shipmentAction, setShipmentAction] = useState<"pickup" | "tracking" | "cancel" | null>(null);
  const [shipmentActionError, setShipmentActionError] = useState("");
  const [pickupDate, setPickupDate] = useState(() => istDateInputValue(1));
  const [shipmentNotice, setShipmentNotice] = useState("");
  const [showTrackingHistory, setShowTrackingHistory] = useState(false);
  const [copiedAwb, setCopiedAwb] = useState(false);
  const [copiedPaymentId, setCopiedPaymentId] = useState(false);

  const handleCopyAwb = (awb: string) => {
    if (!awb) return;
    navigator.clipboard.writeText(awb);
    setCopiedAwb(true);
    setTimeout(() => setCopiedAwb(false), 2000);
  };

  const handleCopyPaymentId = (pid: string) => {
    if (!pid) return;
    navigator.clipboard.writeText(pid);
    setCopiedPaymentId(true);
    setTimeout(() => setCopiedPaymentId(false), 2000);
  };

  const [isCancelItemsModalOpen, setIsCancelItemsModalOpen] = useState(false);
  const [adminCancelItemsMap, setAdminCancelItemsMap] = useState<Record<string, number>>({});
  const [adminCancelReason, setAdminCancelReason] = useState("Administrative cancellation");
  const [cancelItemsLoading, setCancelItemsLoading] = useState(false);
  const [cancelItemsError, setCancelItemsError] = useState("");

  const [syncingRefunds, setSyncingRefunds] = useState(false);
  const [syncRefundsMessage, setSyncRefundsMessage] = useState<string | null>(null);

  const [staffNoteInput, setStaffNoteInput] = useState("");
  const [savingStaffNote, setSavingStaffNote] = useState(false);
  const [staffNoteError, setStaffNoteError] = useState("");

  const handleAddStaffNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = staffNoteInput.trim();
    if (!trimmed) return;
    setSavingStaffNote(true);
    setStaffNoteError("");
    try {
      await api.post(`/admin/orders/${orderId}/staff-notes`, { text: trimmed });
      setStaffNoteInput("");
      await fetchOrder();
    } catch (err: any) {
      setStaffNoteError(err?.response?.data?.message || "Failed to save staff note");
    } finally {
      setSavingStaffNote(false);
    }
  };

  const handleSyncRefunds = async () => {
    setSyncingRefunds(true);
    setSyncRefundsMessage(null);
    try {
      const res = await api.post(`/admin/orders/${orderId}/refunds/sync`);
      if (res.data?.success) {
        setSyncRefundsMessage(res.data.message);
        await fetchOrder();
      }
    } catch (err: any) {
      setSyncRefundsMessage(err.response?.data?.message || "Failed to sync refund status with gateway");
    } finally {
      setSyncingRefunds(false);
    }
  };

  const handleDispatchShipment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (opInFlightRef.current) return;
    if (dispatchMode === "MANUAL") {
      if (!manualCarrierInput.trim()) {
        setShipmentModalError("Carrier Name is required for manual dispatch");
        return;
      }
      if (!manualAwbInput.trim()) {
        setShipmentModalError("Tracking / AWB Number is required for manual dispatch");
        return;
      }
    }
    const weight = Number(weightGramsInput);
    if (!weight || weight <= 0) {
      setShipmentModalError("Package weight must be greater than 0 grams");
      return;
    }

    opInFlightRef.current = true;
    setStatusLoading(true);
    setShipmentModalError("");
    try {
      const payload: Record<string, unknown> = {
        mode: dispatchMode,
        weightGrams: weight,
        lengthCm: Number(lengthCmInput) || 30,
        widthCm: Number(widthCmInput) || 25,
        heightCm: Number(heightCmInput) || 5,
      };
      if (dispatchMode === "MANUAL") {
        payload.carrier = manualCarrierInput.trim();
        payload.trackingNumber = manualAwbInput.trim();
        payload.trackViaNimbusPost = trackViaNimbusPost;
      }

      await api.post(`/admin/orders/${orderId}/shipment`, payload, {
        headers: { "Idempotency-Key": crypto.randomUUID() },
      });
      setIsShipmentModalOpen(false);
      setManualAwbInput("");
      await fetchOrder();
    } catch (err: any) {
      setShipmentModalError(err.response?.data?.message || "Failed to create courier shipment");
    } finally {
      setStatusLoading(false);
      opInFlightRef.current = false;
    }
  };

  const handleOpenInspect = async (item: any) => {
    setInspectItem(item);
    setInspectProductData(null);
    const prodId = typeof item.productId === "object" ? item.productId?._id : item.productId;
    if (prodId) {
      setInspectLoading(true);
      try {
        const res = await api.get(`/admin/products/${prodId}`);
        if (res.data?.success) {
          setInspectProductData(res.data.data);
        }
      } catch (err) {
        console.error("Failed to fetch product details for cross-confirmation", err);
      } finally {
        setInspectLoading(false);
      }
    }
  };
  const fetchOrder = useCallback(async () => {
    try {
      const res = await api.get(`/admin/orders/${orderId}`);
      setData(res.data.data);

      const refundRes = await api.get(`/admin/orders/${orderId}/refunds`);
      setRefunds(refundRes.data.data);

      try {
        const shipmentRes = await api.get(`/admin/orders/${orderId}/shipment`);
        setShipment(shipmentRes.data.data);
      } catch (err) {
        console.error('Failed to fetch shipment', err);
      }

      try {
        const fulfillmentRes = await api.get(`/admin/orders/${orderId}/fulfillment`);
        setFulfillment(fulfillmentRes.data.data?.fulfillment);
      } catch (err) {
        console.error('Failed to fetch fulfillment', err);
      }
    } catch (err: any) {
      setError(err.response?.data?.message || "Failed to load order details");
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    fetchOrder();
    fetchAdminPermissions().then(setAdminPerms).catch(() => {});
  }, [fetchOrder]);

  const handleStatusChange = async (newStatus: string) => {
    setOperationAction(`status_${newStatus}`);
    setStatusLoading(true);
    setActionError("");
    try {
      await api.patch(`/admin/orders/${orderId}/status`, { status: newStatus });
      await fetchOrder(); // Reload
    } catch (err: any) {
      setActionError(err.response?.data?.message || "Failed to update status");
    } finally {
      setStatusLoading(false);
      setOperationAction(null);
    }
  };

  const handleToggleArchive = async (archived: boolean) => {
    setOperationAction(archived ? "archive_order" : "restore_order");
    setStatusLoading(true);
    setActionError("");
    try {
      await api.patch("/admin/orders/bulk-archive", {
        orderIds: [orderId],
        archived,
      });
      toast.success(archived ? "Order moved to Archived" : "Order restored from Archived");
      await fetchOrder();
    } catch (err: any) {
      setActionError(
        err.response?.data?.message ||
          (archived ? "Failed to archive order" : "Failed to restore order")
      );
    } finally {
      setStatusLoading(false);
      setOperationAction(null);
    }
  };

  const isOfflinePaidOrder = Boolean(
    data?.paymentStatus === "PAID" &&
      (data?.payment?.isOffline ||
        (data?.payment?.provider && !["RAZORPAY", "RAZORPAY_MANUAL"].includes(data?.payment?.provider)))
  );

  const openOfflineRefundModal = (action: "issue" | "cancel" | "settle", refundObj?: any) => {
    setOfflineRefundError("");
    setOfflineRefundRef("");
    setOfflineRefundNotes("");
    const defaultMode =
      data?.payment?.manualPaymentMode && ["UPI", "BANK_TRANSFER", "CASH"].includes(data.payment.manualPaymentMode)
        ? (data.payment.manualPaymentMode as "UPI" | "BANK_TRANSFER" | "CASH")
        : "UPI";
    setOfflineRefundMode(defaultMode);
    if (action === "issue") {
      const remaining = Math.max(
        0,
        (data?.payment?.amount ?? data?.total ?? 0) -
          (data?.payment?.refundedAmount || 0) -
          (data?.payment?.pendingRefundAmount || 0)
      );
      setOfflineRefundAmount(String(remaining > 0 ? remaining : data?.total || ""));
      setOfflineRefundReason("Partial Refund");
      setOfflineRefundAlreadyPaid(true);
      setOfflineRefundModal({ action: "issue" });
    } else if (action === "cancel") {
      setOfflineRefundAmount(String(data?.total || ""));
      setOfflineRefundReason("Cancelled by admin");
      setOfflineRefundAlreadyPaid(false);
      setOfflineRefundModal({ action: "cancel" });
    } else if (action === "settle" && refundObj) {
      setOfflineRefundAmount(String(refundObj.amount || ""));
      setOfflineRefundReason(refundObj.reason || "");
      setOfflineRefundAlreadyPaid(true);
      setOfflineRefundModal({ action: "settle", refundId: refundObj._id });
    }
  };

  const handleSubmitOfflineRefundModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!offlineRefundModal || offlineRefundSubmitting) return;
    setOfflineRefundError("");

    const mustValidateRef = offlineRefundModal.action === "settle" || offlineRefundAlreadyPaid;
    const cleanRef = offlineRefundRef.trim();
    if (mustValidateRef) {
      if ((offlineRefundMode === "UPI" || offlineRefundMode === "BANK_TRANSFER") && !/^[A-Za-z0-9._-]{6,120}$/.test(cleanRef)) {
        setOfflineRefundError(`${offlineRefundMode} refund requires a valid UTR / reference ID (min 6 alphanumeric chars).`);
        return;
      }
      if (offlineRefundMode === "CASH" && cleanRef.length < 4) {
        setOfflineRefundError("Cash refund receipt / reference must be at least 4 characters.");
        return;
      }
      if (
        data?.payment?.manualReferenceId &&
        data.payment.manualReferenceId.trim().toUpperCase() === cleanRef.toUpperCase()
      ) {
        setOfflineRefundError("Refund UTR / reference cannot be the same as the customer payment reference.");
        return;
      }
    }

    setOfflineRefundSubmitting(true);
    try {
      if (offlineRefundModal.action === "settle" && offlineRefundModal.refundId) {
        const settleRes = await api.post(`/admin/orders/${orderId}/refunds/${offlineRefundModal.refundId}/settle-offline`, {
          paymentMode: offlineRefundMode,
          referenceId: cleanRef,
          notes: offlineRefundNotes.trim() || undefined,
        });
        if (settleRes.data?.creditNoteError) {
          toast.error(`Offline refund marked as paid, but credit note failed: ${settleRes.data.creditNoteError}`);
        } else {
          toast.success("Offline refund marked as paid.");
        }
      } else if (offlineRefundModal.action === "issue") {
        const parsedAmount = parseFloat(offlineRefundAmount);
        if (isNaN(parsedAmount) || parsedAmount <= 0 || parsedAmount > (data?.total || 0)) {
          setOfflineRefundError(`Invalid amount. Must be between ₹1 and ₹${data?.total || 0}`);
          setOfflineRefundSubmitting(false);
          return;
        }
        if (!offlineRefundReason.trim()) {
          setOfflineRefundError("Refund reason is required.");
          setOfflineRefundSubmitting(false);
          return;
        }
        const issueRes = await api.post(
          `/admin/orders/${orderId}/refund`,
          {
            amount: parsedAmount,
            reason: offlineRefundReason.trim(),
            offlineRefundDetails: {
              alreadyPaid: offlineRefundAlreadyPaid,
              mode: offlineRefundMode,
              referenceId: offlineRefundAlreadyPaid ? cleanRef : undefined,
              notes: offlineRefundNotes.trim() || undefined,
            },
          },
          { headers: { "Idempotency-Key": crypto.randomUUID() } }
        );
        if (issueRes.data?.creditNoteError) {
          toast.error(`Offline refund recorded as paid, but credit note failed: ${issueRes.data.creditNoteError}`);
        } else {
          toast.success(
            offlineRefundAlreadyPaid
              ? `Offline refund of ₹${parsedAmount} recorded as paid.`
              : `Offline refund of ₹${parsedAmount} recorded as pending payout.`
          );
        }
      } else if (offlineRefundModal.action === "cancel") {
        await api.post(
          `/admin/orders/${orderId}/cancel`,
          {
            reason: offlineRefundReason.trim() || "Cancelled by admin",
            offlineRefundDetails: {
              alreadyPaid: offlineRefundAlreadyPaid,
              mode: offlineRefundMode,
              referenceId: offlineRefundAlreadyPaid ? cleanRef : undefined,
              notes: offlineRefundNotes.trim() || undefined,
            },
          },
          { headers: { "Idempotency-Key": crypto.randomUUID() } }
        );
        toast.success(
          offlineRefundAlreadyPaid
            ? "Order cancelled and offline refund recorded as paid."
            : "Order cancelled and offline refund marked as pending."
        );
      }

      setOfflineRefundModal(null);
      await fetchOrder();
    } catch (err: any) {
      setOfflineRefundError(err.response?.data?.message || "Failed to save offline refund");
    } finally {
      setOfflineRefundSubmitting(false);
    }
  };

  const handleCancelOrder = async () => {
    if (isOfflinePaidOrder) {
      openOfflineRefundModal("cancel");
      return;
    }
    if (opInFlightRef.current) return;
    opInFlightRef.current = true;
    try {
      const reasonPrompt = await appPrompt({
        title: "Cancel Order",
        description: "Are you sure you want to cancel this order? Enter an optional cancellation reason:",
        defaultValue: "Cancelled by admin",
        placeholder: "Cancellation reason...",
        confirmLabel: "Cancel Order",
        variant: "danger",
      });
      if (reasonPrompt === null) return;
      setOperationAction("cancel_order");
      setStatusLoading(true);
      setActionError("");
      try {
        await api.post(
          `/admin/orders/${orderId}/cancel`,
          { reason: reasonPrompt.trim() || "Cancelled by admin" },
          { headers: { "Idempotency-Key": crypto.randomUUID() } }
        );
        await fetchOrder(); // Reload
      } catch (err: any) {
        setActionError(err.response?.data?.message || "Failed to cancel order");
      } finally {
        setStatusLoading(false);
        setOperationAction(null);
      }
    } finally {
      opInFlightRef.current = false;
    }
  };

  const handleOpenCancelItemsModal = (preselectedItemId?: string) => {
    setCancelItemsError("");
    setActionError("");
    const map: Record<string, number> = {};
    if (data?.items) {
      data.items.forEach((it: any) => {
        const remaining = it.quantity - (it.cancelledQuantity || 0);
        if (remaining > 0) {
          if (preselectedItemId && it._id === preselectedItemId) {
            map[it._id] = remaining;
          } else {
            map[it._id] = 0;
          }
        }
      });
    }
    setAdminCancelItemsMap(map);
    setIsCancelItemsModalOpen(true);
  };

  const handleAdminCancelItems = async () => {
    setCancelItemsLoading(true);
    setCancelItemsError("");
    setActionError("");
    if (opInFlightRef.current) return;
    opInFlightRef.current = true;
    try {
      const itemsToCancel = Object.entries(adminCancelItemsMap)
        .filter(([_, qty]) => qty > 0)
        .map(([itemId, quantity]) => ({ itemId, quantity }));

      if (itemsToCancel.length === 0) {
        setCancelItemsError("Please select at least one item with quantity > 0 to cancel");
        setCancelItemsLoading(false);
        return;
      }

      const cleanCancelRef = offlineRefundRef.trim();
      if (isOfflinePaidOrder && offlineRefundAlreadyPaid) {
        if ((offlineRefundMode === "UPI" || offlineRefundMode === "BANK_TRANSFER") && !/^[A-Za-z0-9._-]{6,120}$/.test(cleanCancelRef)) {
          setCancelItemsError(`${offlineRefundMode} refund requires a valid UTR / reference ID (min 6 alphanumeric chars).`);
          setCancelItemsLoading(false);
          return;
        }
        if (offlineRefundMode === "CASH" && cleanCancelRef.length < 4) {
          setCancelItemsError("Cash refund receipt / reference must be at least 4 characters.");
          setCancelItemsLoading(false);
          return;
        }
        if (
          data?.payment?.manualReferenceId &&
          data.payment.manualReferenceId.trim().toUpperCase() === cleanCancelRef.toUpperCase()
        ) {
          setCancelItemsError("Refund UTR / reference cannot be the same as the customer payment reference.");
          setCancelItemsLoading(false);
          return;
        }
      }

      await api.post(
        `/admin/orders/${orderId}/cancel-items`,
        {
          items: itemsToCancel,
          reason: adminCancelReason.trim() || "Admin cancelled items",
          ...(isOfflinePaidOrder
            ? {
                offlineRefundDetails: {
                  alreadyPaid: offlineRefundAlreadyPaid,
                  mode: offlineRefundMode,
                  referenceId: offlineRefundAlreadyPaid ? cleanCancelRef : undefined,
                  notes: offlineRefundNotes.trim() || undefined,
                },
              }
            : {}),
        },
        { headers: { "Idempotency-Key": crypto.randomUUID() } }
      );

      setIsCancelItemsModalOpen(false);
      await fetchOrder();
    } catch (err: any) {
      setCancelItemsError(err.response?.data?.message || "Failed to cancel selected items");
    } finally {
      setCancelItemsLoading(false);
      opInFlightRef.current = false;
    }
  };

  // Warehouse Fulfillment Actions
  const handlePickFulfillment = async () => {
    setOperationAction("pick");
    setStatusLoading(true);
    setActionError("");
    try {
      await api.post(`/admin/orders/${orderId}/fulfillment/pick`);
      await fetchOrder();
    } catch (err: any) {
      setActionError(err.response?.data?.message || "Failed to confirm item picking");
    } finally {
      setStatusLoading(false);
      setOperationAction(null);
    }
  };

  const handlePackFulfillment = async () => {
    setOperationAction("pack");
    setStatusLoading(true);
    setActionError("");
    try {
      await api.post(`/admin/orders/${orderId}/fulfillment/pack`, {
        packageDetails: { weightGrams: 600, lengthCm: 30, widthCm: 25, heightCm: 5 }
      });
      await fetchOrder();
    } catch (err: any) {
      setActionError(err.response?.data?.message || "Failed to confirm packing");
    } finally {
      setStatusLoading(false);
      setOperationAction(null);
    }
  };

  const handleQCFulfillment = async (qcStatus: "PASSED" | "FAILED") => {
    setOperationAction(qcStatus === "PASSED" ? "qc_pass" : "qc_fail");
    setStatusLoading(true);
    setActionError("");
    try {
      await api.post(`/admin/orders/${orderId}/fulfillment/qc`, {
        status: qcStatus,
        notes: qcStatus === "PASSED" ? "Quality check passed cleanly." : "Quality check failed inspection."
      });
      await fetchOrder();
    } catch (err: any) {
      setActionError(err.response?.data?.message || "Failed to update Quality Check status");
    } finally {
      setStatusLoading(false);
      setOperationAction(null);
    }
  };

  const handleReadyToShipFulfillment = async () => {
    setOperationAction("ready_to_ship");
    setStatusLoading(true);
    setActionError("");
    try {
      await api.post(`/admin/orders/${orderId}/fulfillment/ready-to-ship`);
      await fetchOrder();
    } catch (err: any) {
      setActionError(err.response?.data?.message || "Failed to mark Ready to Ship");
    } finally {
      setStatusLoading(false);
      setOperationAction(null);
    }
  };

  const handleQuickReadyToShip = async () => {
    if (!order || !fulfillment) return;
    if (order.paymentStatus !== "PAID") {
      setActionError("Payment must be PAID first");
      return;
    }

    const currentStatus = fulfillment.status;
    const steps: Array<{ label: string; progress: string; run: () => Promise<unknown> }> = [];

    if (["UNALLOCATED", "ALLOCATED", "PICKING", "QC_FAILED"].includes(currentStatus)) {
      steps.push(
        {
          label: "Pick",
          progress: "Picking…",
          run: () => api.post(`/admin/orders/${orderId}/fulfillment/pick`),
        },
        {
          label: "Pack",
          progress: "Packing…",
          run: () =>
            api.post(`/admin/orders/${orderId}/fulfillment/pack`, {
              packageDetails: { weightGrams: 600, lengthCm: 30, widthCm: 25, heightCm: 5 },
            }),
        },
        {
          label: "QC",
          progress: "QC…",
          run: () =>
            api.post(`/admin/orders/${orderId}/fulfillment/qc`, {
              status: "PASSED",
              notes: "Quality check passed cleanly.",
            }),
        },
        {
          label: "Ready to Ship",
          progress: "Ready…",
          run: () => api.post(`/admin/orders/${orderId}/fulfillment/ready-to-ship`),
        }
      );
    } else if (currentStatus === "PICKED") {
      steps.push(
        {
          label: "Pack",
          progress: "Packing…",
          run: () =>
            api.post(`/admin/orders/${orderId}/fulfillment/pack`, {
              packageDetails: { weightGrams: 600, lengthCm: 30, widthCm: 25, heightCm: 5 },
            }),
        },
        {
          label: "QC",
          progress: "QC…",
          run: () =>
            api.post(`/admin/orders/${orderId}/fulfillment/qc`, {
              status: "PASSED",
              notes: "Quality check passed cleanly.",
            }),
        },
        {
          label: "Ready to Ship",
          progress: "Ready…",
          run: () => api.post(`/admin/orders/${orderId}/fulfillment/ready-to-ship`),
        }
      );
    } else if (currentStatus === "PACKED") {
      steps.push(
        {
          label: "QC",
          progress: "QC…",
          run: () =>
            api.post(`/admin/orders/${orderId}/fulfillment/qc`, {
              status: "PASSED",
              notes: "Quality check passed cleanly.",
            }),
        },
        {
          label: "Ready to Ship",
          progress: "Ready…",
          run: () => api.post(`/admin/orders/${orderId}/fulfillment/ready-to-ship`),
        }
      );
    } else if (currentStatus === "QC_PASSED") {
      steps.push({
        label: "Ready to Ship",
        progress: "Ready…",
        run: () => api.post(`/admin/orders/${orderId}/fulfillment/ready-to-ship`),
      });
    }

    if (steps.length === 0) return;

    setOperationAction("quick_ready_to_ship");
    setStatusLoading(true);
    setActionError("");
    setQuickReadyProgress(null);

    const completedSteps: string[] = [];
    const progressTrail: string[] = [];

    try {
      for (const step of steps) {
        progressTrail.push(step.progress);
        setQuickReadyProgress(progressTrail.join(" "));
        try {
          await step.run();
          completedSteps.push(step.label);
        } catch (err: any) {
          const backendMsg =
            err?.response?.data?.message || err?.message || `Failed at ${step.label}`;
          const completedNote =
            completedSteps.length > 0
              ? ` (already completed: ${completedSteps.join(" → ")})`
              : "";
          setActionError(
            `Quick Ready to Ship failed at ${step.label}${completedNote}: ${backendMsg}`
          );
          if (completedSteps.length > 0) {
            await fetchOrder();
          }
          return;
        }
      }
      await fetchOrder();
    } finally {
      setStatusLoading(false);
      setOperationAction(null);
      setQuickReadyProgress(null);
    }
  };

  const handleDownloadPackingSlip = async () => {
    setDownloadingPackingSlip(true);
    try {
      const res = await api.get(`/admin/orders/${orderId}/fulfillment/packing-slip`, {
        responseType: "blob",
      });
      const blob = new Blob([res.data], { type: "application/pdf" });
      const url = window.URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => window.URL.revokeObjectURL(url), 60000);
    } catch (err: unknown) {
      const e = err as { response?: { data?: { message?: string } } };
      setActionError(e.response?.data?.message || "Failed to download packing slip.");
    } finally {
      setDownloadingPackingSlip(false);
    }
  };

  const handleDownloadShippingLabel = async (requestedSize: "4x6" | "A4" = labelSize) => {
    setDownloadingLabel(true);
    try {
      const res = await api.get(`/admin/orders/${orderId}/shipment/label`, {
        params: shipment?.provider === "nimbuspost" ? undefined : { size: requestedSize },
        responseType: "blob",
      });
      const blob = res.data instanceof Blob ? res.data : new Blob([res.data], { type: "application/pdf" });
      const contentType = (res.headers?.["content-type"] as string) || blob.type || "";
      const isPdf = contentType.toLowerCase().includes("application/pdf") || blob.type.toLowerCase().includes("application/pdf");

      if (!isPdf || blob.size === 0) {
        let errMsg = "Failed to download shipping label.";
        try {
          const text = await blob.text();
          const parsed = JSON.parse(text);
          if (parsed?.message) {
            errMsg = parsed.message;
          }
        } catch {
          // not JSON text
        }
        setActionError(errMsg);
        return;
      }

      const url = window.URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => window.URL.revokeObjectURL(url), 60000);
    } catch (err: unknown) {
      let message = "Failed to download shipping label.";
      try {
        const e = err as { response?: { data?: unknown } };
        const data = e.response?.data;
        if (data instanceof Blob) {
          const text = await data.text();
          const parsed = JSON.parse(text);
          if (parsed?.message) {
            message = parsed.message;
          }
        } else if (typeof data === "object" && data !== null && "message" in data) {
          message = (data as { message?: string }).message || message;
        }
      } catch {
        // Fallback to default message
      }
      setActionError(message);
    } finally {
      setDownloadingLabel(false);
    }
  };

  const handleRequestPickup = async () => {
    setShipmentAction("pickup");
    setShipmentActionError("");
    setShipmentNotice("");
    try {
      const res = await api.post(`/admin/orders/${orderId}/shipment/pickup`, { pickupDate });
      const pickupId = res.data?.data?.pickupId;
      setShipmentNotice(
        `Pickup requested${pickupId ? ` (ID: ${pickupId})` : ""} for ${pickupDate}.`
      );
      await fetchOrder();
    } catch (err: any) {
      setShipmentActionError(err.response?.data?.message || "Failed to schedule pickup.");
    } finally {
      setShipmentAction(null);
    }
  };

  const handleRefreshTracking = async () => {
    setShipmentAction("tracking");
    setShipmentActionError("");
    setShipmentNotice("");
    try {
      const res = await api.post(`/admin/orders/${orderId}/shipment/tracking/refresh`);
      const status = res.data?.data?.status;
      setShipmentNotice(
        status ? `Tracking refreshed — current status: ${status}.` : "Tracking refreshed."
      );
      setShowTrackingHistory(true);
      await fetchOrder();
    } catch (err: any) {
      setShipmentActionError(err.response?.data?.message || "Failed to refresh tracking.");
    } finally {
      setShipmentAction(null);
    }
  };

  const handleCancelShipment = async () => {
    if (opInFlightRef.current) return;
    opInFlightRef.current = true;
    try {
      const confirmed = await appConfirm({
        title: "Cancel Courier Shipment",
        description: "Cancel this shipment with the courier? This cannot be undone.",
        confirmLabel: "Cancel Shipment",
        variant: "danger",
      });
      if (!confirmed) return;
      setShipmentAction("cancel");
      setShipmentActionError("");
      setShipmentNotice("");
      try {
        await api.post(
          `/admin/orders/${orderId}/shipment/cancel`,
          {},
          { headers: { "Idempotency-Key": crypto.randomUUID() } }
        );
        setShipmentNotice("Shipment cancelled.");
        await fetchOrder();
      } catch (err: any) {
        setShipmentActionError(err.response?.data?.message || "Failed to cancel shipment.");
      } finally {
        setShipmentAction(null);
      }
    } finally {
      opInFlightRef.current = false;
    }
  };

  const handleIssueRefund = async () => {
    if (isOfflinePaidOrder) {
      openOfflineRefundModal("issue");
      return;
    }
    if (opInFlightRef.current) return;
    opInFlightRef.current = true;
    try {
      const amountStr = await appPrompt({
        title: "Issue Refund",
        description: `Enter refund amount in ₹ (Order Total: ₹${order.total}):`,
        defaultValue: String(order.total),
        inputType: "number",
        min: 1,
        max: order.total,
        step: "0.01",
        required: true,
        confirmLabel: "Next",
        validate: (val) => {
          const n = parseFloat(val);
          if (isNaN(n) || n <= 0 || n > order.total) {
            return `Invalid amount. Must be between ₹1 and ₹${order.total}`;
          }
          return null;
        },
      });
      if (!amountStr) return;
      const amount = parseFloat(amountStr);
      if (isNaN(amount) || amount <= 0 || amount > order.total) {
        toast.error(`Invalid amount. Must be between ₹1 and ₹${order.total}`);
        return;
      }
      const reason = await appPrompt({
        title: "Refund Reason",
        description: "Enter reason for refund (e.g. Partial Return, Customer Compensation):",
        defaultValue: "Partial Refund",
        required: true,
        confirmLabel: "Issue Refund",
        variant: "danger",
      });
      if (!reason || !reason.trim()) return;

      const refundIdempotencyKey = crypto.randomUUID();
      setOperationAction("refund");
      setStatusLoading(true);
      try {
        const res = await api.post(
          `/admin/orders/${orderId}/refund`,
          { amount, reason: reason.trim() },
          { headers: { "Idempotency-Key": refundIdempotencyKey } }
        );
        if (res.data?.creditNoteError) {
          toast.error(res.data?.message || `Refund processed, but credit note failed: ${res.data.creditNoteError}`);
        } else {
          toast.success(res.data?.message || `Refund of ₹${amount} initiated successfully!`);
        }
        await fetchOrder();
      } catch (err: unknown) {
        const e = err as { response?: { data?: { message?: string } } };
        toast.error(e.response?.data?.message || "Failed to process refund");
      } finally {
        setStatusLoading(false);
        setOperationAction(null);
      }
    } finally {
      opInFlightRef.current = false;
    }
  };
  const handleSyncPaymentFromRazorpay = async () => {
    if (syncingPayment || opInFlightRef.current) return;
    setSyncingPayment(true);
    try {
      const res = await api.post(`/admin/orders/${orderId}/sync-payment`);
      toast.success(res.data?.message || "Payment verified with Razorpay and order marked as PAID.");
      await fetchOrder();
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Could not verify payment with Razorpay.");
    } finally {
      setSyncingPayment(false);
    }
  };

  const handleManualMarkPaid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (markingPaid || opInFlightRef.current) return;
    if (manualPayRef.trim().length < 4) {
      toast.error("Please enter a valid UTR / Transaction Reference ID (min 4 chars).");
      return;
    }
    setMarkingPaid(true);
    try {
      const res = await api.post(`/admin/orders/${orderId}/mark-paid`, {
        paymentMode: manualPayMode,
        referenceId: manualPayRef.trim(),
        notes: manualPayNotes.trim() || undefined,
      });
      toast.success(res.data?.message || "Order manually marked as PAID.");
      setShowManualPayForm(false);
      setManualPayRef("");
      setManualPayNotes("");
      await fetchOrder();
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to mark order as PAID.");
    } finally {
      setMarkingPaid(false);
    }
  };

  if (loading) return <div className="p-8 text-center text-on-surface-variant">Loading order details...</div>;
  if (error) return <div className="p-8 text-error bg-error-container/20">{error}</div>;
  if (!data) return <div className="p-8 text-on-surface-variant">Order not found</div>;

  const { order, payment, paymentAttempts } = data;
  const canRefundAction = can(adminPerms, "canRefund");
  const canManageOrdersAction = canManage(adminPerms, "orders");
  const canManageReturnsAction = canManage(adminPerms, "returns");

  const handleOpenInitiateReturn = () => {
    const qtyMap: Record<string, number> = {};
    const reasonMap: Record<string, string> = {};
    (order.items || []).forEach((it: any) => {
      const vId = String(it.variantId);
      const netQty = Math.max(0, (it.quantity || 0) - (it.cancelledQuantity || 0));
      if (netQty > 0 && qtyMap[vId] === undefined) {
        qtyMap[vId] = netQty;
        reasonMap[vId] = "WRONG_SIZE";
      }
    });
    setReturnItemQtyMap(qtyMap);
    setReturnItemReasonMap(reasonMap);
    setReturnAdminNote("");
    setIsInitiateReturnOpen(true);
  };

  const handleSubmitInitiateReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (initiatingReturn) return;
    const selected = Object.entries(returnItemQtyMap)
      .filter(([, qty]) => qty > 0)
      .map(([variantId, quantity]) => ({
        variantId,
        quantity,
        reason: returnItemReasonMap[variantId] || "OTHER",
      }));
    if (selected.length === 0) {
      toast.error("Select at least one item quantity to return.");
      return;
    }
    setInitiatingReturn(true);
    try {
      const res = await api.post(`/admin/orders/${orderId}/returns`, {
        requestType: "RETURN",
        items: selected,
        adminNote: returnAdminNote.trim() || undefined,
      });
      toast.success("Return initiated and approved. Redirecting to reverse pickup...");
      setIsInitiateReturnOpen(false);
      const returnId = res.data?.data?._id;
      if (returnId) {
        router.push(`/admin/returns/${returnId}`);
      } else {
        await fetchOrder();
      }
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to initiate return.");
    } finally {
      setInitiatingReturn(false);
    }
  };

  // Order Lifecycle Timeline Stage helper
  const getTimelineStages = () => {
    const isPaid = order.paymentStatus === 'PAID';
    const isConfirmed = ['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'].includes(order.status);
    const isShipped = ['SHIPPED', 'DELIVERED'].includes(order.status);
    const isDelivered = order.status === 'DELIVERED';
    const isCancelled = order.status === 'CANCELLED';

    return [
      { id: 'placed', label: 'Order Placed', date: order.createdAt, status: 'complete' },
      { id: 'payment', label: 'Payment Received', date: isPaid ? (payment?.updatedAt || order.updatedAt) : null, status: isPaid ? 'complete' : isCancelled ? 'failed' : 'pending' },
      { id: 'confirmed', label: 'Order Confirmed', date: isConfirmed ? order.updatedAt : null, status: isConfirmed ? 'complete' : isCancelled ? 'failed' : 'pending' },
      { id: 'shipped', label: 'Order Shipped', date: isShipped ? (shipment?.shippedAt || order.updatedAt) : null, status: isShipped ? 'complete' : isCancelled ? 'failed' : 'pending' },
      { id: 'delivered', label: 'Order Delivered', date: isDelivered ? (shipment?.deliveredAt || order.updatedAt) : null, status: isDelivered ? 'complete' : isCancelled ? 'failed' : 'pending' },
    ];
  };

  const timelineStages = getTimelineStages();

  const shipmentProviderIsIntegrated = Boolean(shipment && shipment.provider !== "manual");
  const canSchedulePickup = Boolean(
    shipmentProviderIsIntegrated &&
      shipment &&
      !["PICKED_UP", "SHIPPED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "NDR", "RTO", "CANCELLED"].includes(
        shipment.status
      )
  );
  const canCancelShipment = Boolean(
    shipment && !["DELIVERED", "CANCELLED", "RTO"].includes(shipment.status)
  );
  const trackingHistory = sortTrackingHistoryNewestFirst<any>(
    shipment?.trackingHistory
  );
  const latestTrackingVisual = getTrackingEventStatusVisual(
    trackingHistory[0]?.status
  );
  const groupedTrackingHistory = groupTrackingEventsByIstDate(
    trackingHistory.slice(0, 10)
  );

  return (
    <div className="flex flex-col gap-element-gap md:gap-gutter pb-16 relative">
      {/* Active Operation Progress Bar Indicator */}
      {(statusLoading || downloadingInvoice || downloadingPackingSlip || downloadingLabel || shipmentAction !== null) && (
        <div className="fixed top-0 left-0 right-0 z-50">
          <div className="h-1 bg-primary/20 overflow-hidden">
            <div className="h-full bg-primary w-2/5 animate-shimmer" />
          </div>
          <div className="absolute top-2 right-4 bg-primary text-on-primary px-3 py-1 rounded-full text-xs font-mono font-bold shadow-lg flex items-center gap-2 animate-bounce">
            <span className="material-symbols-outlined text-[16px] animate-spin">sync</span>
            <span>Processing Operation...</span>
          </div>
        </div>
      )}

      {/* Back Button */}
      <div>
        <Link href="/admin/orders" className="inline-flex items-center gap-2 text-on-surface-variant hover:text-primary transition-colors font-label-caps text-[12px]">
          <span className="material-symbols-outlined text-[16px]">arrow_back</span>
          BACK TO ORDERS
        </Link>
      </div>

      {/* Order Header & Actions */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 bg-surface-container-lowest p-4 sm:p-6 rounded-xl border border-outline-variant/20 shadow-xs">
        <div className="w-full sm:w-auto">
          <div className="flex flex-wrap items-center gap-2 sm:gap-3 mb-1">
            <h2 className="font-headline-lg text-xl sm:text-2xl font-bold text-on-surface">Order #{order.orderNumber}</h2>
            {order.partiallyCancelled && (
              <span className="px-2.5 py-0.5 rounded-full font-label-caps text-[10px] font-bold uppercase tracking-wider bg-amber-100 text-amber-800 border border-amber-300 flex items-center gap-1">
                Partially Cancelled
              </span>
            )}
            {order.isArchived && (
              <span className="px-2.5 py-0.5 rounded-full font-label-caps text-[10px] font-bold uppercase tracking-wider bg-neutral-200 text-neutral-800 border border-neutral-300 flex items-center gap-1">
                <span className="material-symbols-outlined text-[12px]">inventory_2</span>
                Archived
              </span>
            )}
            <span className={`px-2.5 py-0.5 border rounded-full font-label-caps text-[10px] font-bold flex items-center gap-1 ${getStatusBadgeClass(order.status)}`}>
              {formatStatusLabel(order.status)}
            </span>
            {order.placedByStaff?.name && (
              <span
                className="px-2.5 py-0.5 rounded-full font-mono text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 flex items-center gap-1"
                title={order.placedByStaff.email ? `Placed by ${order.placedByStaff.name} (${order.placedByStaff.email})` : undefined}
              >
                <span className="material-symbols-outlined text-[12px]">support_agent</span>
                <span>Assisted by {order.placedByStaff.name}</span>
              </span>
            )}
          </div>
          <p className="font-body-sm text-sm font-medium text-on-surface-variant flex items-center gap-1.5 mt-1.5">
            <span className="material-symbols-outlined text-[16px]">calendar_today</span>
            <span>
              {new Date(order.createdAt).toLocaleString('en-IN', {
                day: 'numeric',
                month: 'short',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
                timeZone: 'Asia/Kolkata',
              })} IST
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 w-full lg:w-auto">
          {/* Routine Document Actions */}
          <button
            type="button"
            onClick={async () => {
              setDownloadingInvoice(true);
              try {
                await downloadOrViewInvoicePdf(order._id, `Invoice-${order.orderNumber}.pdf`);
              } finally {
                setDownloadingInvoice(false);
              }
            }}
            disabled={downloadingInvoice}
            className="flex-1 sm:flex-none justify-center px-3.5 py-2.5 bg-surface-container-high border border-outline-variant/30 text-on-surface rounded-lg font-mono text-xs uppercase font-bold hover:bg-surface-container transition-colors flex items-center gap-1.5 min-h-[40px] cursor-pointer disabled:opacity-60"
            title="Download Tax Invoice PDF"
          >
            <span className={`material-symbols-outlined text-[18px] ${downloadingInvoice ? "animate-spin text-primary" : ""}`}>
              {downloadingInvoice ? "sync" : "download"}
            </span>
            <span>{downloadingInvoice ? "Generating..." : "Tax Invoice"}</span>
          </button>

          {data?.invoice?.invoiceNumber && (
            <span className="px-2.5 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant/30 font-mono text-[11px] text-on-surface">
              {data.invoice.documentType === "COMMERCIAL_BILL"
                ? "Commercial Bill"
                : data.invoice.documentType === "BILL_OF_SUPPLY"
                  ? "Bill of Supply"
                  : "Tax Invoice"}
              : <strong>{data.invoice.invoiceNumber}</strong>
            </span>
          )}

          {Array.isArray(data?.creditNotes) &&
            data.creditNotes.map((cn: any) => (
              <span
                key={cn.creditNoteNumber}
                className="px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 font-mono text-[11px] text-amber-900"
              >
                CN: <strong>{cn.creditNoteNumber}</strong> (₹{Number(cn.totalRefundAmount || 0).toLocaleString("en-IN")})
              </span>
            ))}

          {canManageOrdersAction && order.isArchived ? (
            <button
              type="button"
              onClick={() => handleToggleArchive(false)}
              disabled={statusLoading}
              className="flex-1 sm:flex-none justify-center px-3.5 py-2.5 bg-surface-container-high border border-outline-variant/40 text-on-surface rounded-lg font-mono text-xs uppercase font-bold hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] flex items-center gap-1.5 min-h-[40px] cursor-pointer disabled:opacity-60"
              title="Restore order back to active Orders list"
            >
              <span className={`material-symbols-outlined text-[18px] ${operationAction === "restore_order" ? "animate-spin" : ""}`}>
                {operationAction === "restore_order" ? "sync" : "unarchive"}
              </span>
              <span>{operationAction === "restore_order" ? "Restoring..." : "Restore Order"}</span>
            </button>
          ) : canManageOrdersAction && isOrderArchivable(order) ? (
            <button
              type="button"
              onClick={() => handleToggleArchive(true)}
              disabled={statusLoading}
              className="flex-1 sm:flex-none justify-center px-3.5 py-2.5 bg-surface-container-high border border-outline-variant/40 text-on-surface rounded-lg font-mono text-xs uppercase font-bold hover:bg-surface-container transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] flex items-center gap-1.5 min-h-[40px] cursor-pointer disabled:opacity-60"
              title="Move failed/expired order to Archived"
            >
              <span className={`material-symbols-outlined text-[18px] ${operationAction === "archive_order" ? "animate-spin" : ""}`}>
                {operationAction === "archive_order" ? "sync" : "archive"}
              </span>
              <span>{operationAction === "archive_order" ? "Archiving..." : "Archive Order"}</span>
            </button>
          ) : null}

          {/* Routine Workflow Progress Actions */}
          {canManageOrdersAction && order.status === 'CONFIRMED' && (
            <button 
              onClick={() => handleStatusChange('PROCESSING')}
              disabled={statusLoading}
              className="flex-1 sm:flex-none justify-center px-5 py-2.5 bg-primary text-on-primary rounded-lg font-mono text-xs uppercase font-bold hover:opacity-90 transition-opacity flex items-center gap-2 min-h-[40px] disabled:opacity-60 cursor-pointer"
            >
              {operationAction === "status_PROCESSING" ? (
                <>
                  <span className="material-symbols-outlined text-[18px] animate-spin">sync</span>
                  <span>Moving to Processing...</span>
                </>
              ) : (
                <span>Move to Processing</span>
              )}
            </button>
          )}
          {canManageOrdersAction && order.status === 'PROCESSING' && (
            <button 
              onClick={() => {
                setDispatchMode("MANUAL");
                setIsShipmentModalOpen(true);
                setShipmentModalError("");
              }}
              disabled={statusLoading}
              className="flex-1 sm:flex-none justify-center px-4 py-2.5 bg-surface-container-high border border-outline-variant/30 text-on-surface rounded-lg font-mono text-xs uppercase font-bold hover:bg-surface-container transition-colors flex items-center gap-1.5 min-h-[40px] cursor-pointer disabled:opacity-60"
            >
              <span className="material-symbols-outlined text-[18px]">local_shipping</span>
              <span>Manual Dispatch (Offline)</span>
            </button>
          )}
          {canManageOrdersAction && order.status === 'SHIPPED' && (
            <button 
              onClick={async () => {
                const confirmed = await appConfirm({
                  title: "Confirm Delivery",
                  description: "Mark this order shipment as delivered?",
                  confirmLabel: "Mark Delivered",
                });
                if (!confirmed) return;
                setOperationAction("mark_delivered");
                setStatusLoading(true);
                try {
                  await api.patch(`/admin/orders/${orderId}/shipment`, { status: 'DELIVERED' });
                  toast.success("Order marked as delivered");
                  await fetchOrder();
                } catch(err: any) {
                  toast.error(err.response?.data?.message || 'Failed to update delivery');
                } finally {
                  setStatusLoading(false);
                  setOperationAction(null);
                }
              }}
              disabled={statusLoading}
              className="w-full sm:w-auto justify-center px-5 py-2.5 bg-primary text-on-primary rounded-lg font-mono text-xs uppercase font-bold hover:opacity-90 transition-opacity flex items-center gap-2 min-h-[40px] disabled:opacity-60 shadow-xs cursor-pointer"
            >
              <span className={`material-symbols-outlined text-[18px] ${operationAction === "mark_delivered" ? "animate-spin" : ""}`}>
                {operationAction === "mark_delivered" ? "sync" : "check_circle"}
              </span>
              <span>{operationAction === "mark_delivered" ? "Marking Delivered..." : "Mark Delivered"}</span>
            </button>
          )}

          {/* Visual Separator for Destructive / Financial Actions */}
          {(order.paymentStatus === 'PAID' || ['PENDING', 'CONFIRMED', 'PROCESSING'].includes(order.status)) && (
            <div className="h-6 w-px bg-outline-variant/30 hidden sm:block mx-1" />
          )}

          {/* Sensitive / Destructive Actions (Grouped & Visually Distinct) */}
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            {order.status === 'DELIVERED' && canManageReturnsAction && (
              <button
                type="button"
                onClick={handleOpenInitiateReturn}
                disabled={statusLoading}
                className="flex-1 sm:flex-none justify-center px-3.5 py-2.5 bg-surface-container-high border border-outline-variant/40 text-on-surface rounded-lg font-mono text-xs uppercase font-bold hover:bg-surface-container active:scale-[0.97] transition-colors flex items-center gap-1.5 min-h-[40px] cursor-pointer disabled:opacity-60"
                title="Initiate a return on behalf of customer and book reverse pickup"
              >
                <span className="material-symbols-outlined text-[18px] text-primary">assignment_return</span>
                <span>Initiate Return</span>
              </button>
            )}
            {order.paymentStatus === 'PAID' && order.status !== 'CANCELLED' && canManageOrdersAction && canRefundAction && (
              <button
                type="button"
                onClick={handleIssueRefund}
                disabled={statusLoading}
                className="flex-1 sm:flex-none justify-center px-3.5 py-2.5 bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 rounded-lg font-mono text-xs uppercase font-bold hover:bg-amber-500/20 active:scale-[0.97] transition-colors flex items-center gap-1.5 min-h-[40px] cursor-pointer disabled:opacity-60"
                title="Initiate refund via payment gateway"
              >
                <span className={`material-symbols-outlined text-[18px] text-amber-600 dark:text-amber-400 ${operationAction === "refund" ? "animate-spin" : ""}`}>
                  {operationAction === "refund" ? "sync" : "currency_rupee"}
                </span>
                <span>{operationAction === "refund" ? "Processing Refund..." : "Issue Refund"}</span>
              </button>
            )}
            {['PENDING', 'CONFIRMED', 'PROCESSING'].includes(order.status) && canManageOrdersAction && canRefundAction && (
              <>
                <button 
                  type="button"
                  onClick={() => handleOpenCancelItemsModal()}
                  disabled={statusLoading}
                  className="flex-1 sm:flex-none justify-center px-3.5 py-2.5 bg-error-container/10 text-error border border-error/20 rounded-lg font-mono text-xs uppercase font-bold hover:bg-error-container/20 transition-colors flex items-center gap-1.5 min-h-[40px] disabled:opacity-60 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[18px]">remove_shopping_cart</span>
                  <span>Cancel Items</span>
                </button>
                <button 
                  onClick={handleCancelOrder}
                  disabled={statusLoading}
                  className="flex-1 sm:flex-none justify-center px-3.5 py-2.5 bg-error-container/20 text-error border border-error/20 rounded-lg font-mono text-xs uppercase font-bold hover:bg-error-container/30 transition-colors flex items-center gap-1.5 min-h-[40px] disabled:opacity-60 cursor-pointer"
                >
                  <span className={`material-symbols-outlined text-[18px] ${operationAction === "cancel_order" ? "animate-spin" : ""}`}>
                    {operationAction === "cancel_order" ? "sync" : "cancel"}
                  </span>
                  <span>{operationAction === "cancel_order" ? "Cancelling..." : "Cancel Order"}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
      {/* Order Lifecycle Step Timeline Card */}
      <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-4 sm:p-6 shadow-sm">
        <h3 className="font-label-caps text-xs font-bold text-on-surface uppercase tracking-wider mb-4 sm:mb-6">Order Lifecycle Timeline</h3>
        {/* Desktop / Tablet view */}
        <div className="hidden md:flex justify-between items-center gap-2 relative">
          <div className="absolute top-5 left-8 right-8 h-0.5 bg-outline-variant/30 -translate-y-1/2 z-0" />
          {timelineStages.map((stage) => {
            const isComplete = stage.status === 'complete';
            const isFailed = stage.status === 'failed';
            return (
              <div key={stage.id} className="flex-1 flex flex-col items-center text-center gap-2 relative z-10">
                <div
                  className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-sm transition-colors ${
                    isComplete
                      ? 'bg-primary text-on-primary shadow-md'
                      : isFailed
                      ? 'bg-error-container text-error border border-error/30'
                      : 'bg-surface-container-high text-on-surface-variant/40 border border-outline-variant/40'
                  }`}
                >
                  {isComplete ? (
                    <span className="material-symbols-outlined text-[20px]">check</span>
                  ) : isFailed ? (
                    <span className="material-symbols-outlined text-[20px]">close</span>
                  ) : (
                    <span className="w-2.5 h-2.5 rounded-full bg-outline-variant/60" />
                  )}
                </div>
                <div className="flex flex-col">
                  <span className={`font-label-caps text-xs font-bold ${isComplete ? 'text-on-surface' : isFailed ? 'text-error' : 'text-on-surface-variant/60'}`}>
                    {stage.label}
                  </span>
                  {stage.date ? (
                    <span className="text-[11px] text-on-surface-variant/80 font-mono mt-0.5">
                      {formatIstDateTimeShort(stage.date)} IST
                    </span>
                  ) : (
                    <span className="text-[10px] text-on-surface-variant/40 font-mono mt-0.5 italic">Pending</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Mobile View: Vertical Step Flow */}
        <div className="flex md:hidden flex-col gap-3.5 relative pl-2">
          <div className="absolute top-4 bottom-4 left-6 w-0.5 bg-outline-variant/30 z-0" />
          {timelineStages.map((stage) => {
            const isComplete = stage.status === 'complete';
            const isFailed = stage.status === 'failed';
            return (
              <div key={stage.id} className="flex items-center gap-3 relative z-10">
                <div
                  className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs shrink-0 transition-colors ${
                    isComplete
                      ? 'bg-primary text-on-primary shadow-sm'
                      : isFailed
                      ? 'bg-error-container text-error border border-error/30'
                      : 'bg-surface-container-high text-on-surface-variant/40 border border-outline-variant/40'
                  }`}
                >
                  {isComplete ? (
                    <span className="material-symbols-outlined text-[16px]">check</span>
                  ) : isFailed ? (
                    <span className="material-symbols-outlined text-[16px]">close</span>
                  ) : (
                    <span className="w-2 h-2 rounded-full bg-outline-variant/60" />
                  )}
                </div>
                <div className="flex-1 flex items-center justify-between min-w-0 bg-surface-container-low/40 p-2.5 rounded-lg border border-outline-variant/20">
                  <span className={`font-label-caps text-xs font-bold truncate ${isComplete ? 'text-on-surface' : isFailed ? 'text-error' : 'text-on-surface-variant/60'}`}>
                    {stage.label}
                  </span>
                  {stage.date ? (
                    <span className="text-[10px] text-on-surface-variant font-mono shrink-0 ml-2">
                      {formatIstDateTimeShort(stage.date)} IST
                    </span>
                  ) : (
                    <span className="text-[10px] text-on-surface-variant/40 font-mono shrink-0 ml-2 italic">Pending</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>


      {/* Main Content Grid: Responsive 12-Column Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Primary Operational Column (Left - 7 cols) */}
        <div className="lg:col-span-7 xl:col-span-7 space-y-6">
          {/* Warehouse Fulfillment Pipeline Card */}
          {fulfillment && (
            <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-6 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 pb-4 border-b border-outline-variant/20">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-primary text-[20px]">warehouse</span>
                    <h3 className="font-label-caps text-xs font-bold text-on-surface uppercase tracking-wider">
                      Warehouse Operations
                    </h3>
                  </div>
                  {/* Step pipeline highlighting completed/active stages */}
                  {(() => {
                    const stages = [
                      {
                        id: "pick",
                        name: "Pick",
                        completed: ["PICKED", "PACKED", "QC_PASSED", "READY_TO_SHIP", "HANDED_OVER"].includes(fulfillment.status),
                        active: ["UNALLOCATED", "ALLOCATED"].includes(fulfillment.status),
                      },
                      {
                        id: "pack",
                        name: "Pack",
                        completed: ["PACKED", "QC_PASSED", "READY_TO_SHIP", "HANDED_OVER"].includes(fulfillment.status),
                        active: fulfillment.status === "PICKED",
                      },
                      {
                        id: "qc",
                        name: "QC",
                        completed: ["QC_PASSED", "READY_TO_SHIP", "HANDED_OVER"].includes(fulfillment.status),
                        active: fulfillment.status === "PACKED",
                      },
                      {
                        id: "ready",
                        name: "Ready to Ship",
                        completed: ["READY_TO_SHIP", "HANDED_OVER"].includes(fulfillment.status),
                        active: fulfillment.status === "QC_PASSED",
                      },
                    ];
                    return (
                      <div className="flex flex-wrap items-center gap-1.5 mt-2">
                        {stages.map((st, i) => (
                          <div key={st.id} className="flex items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[11px] font-mono font-medium ${
                                st.completed
                                  ? "bg-emerald-50 text-emerald-800 border border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300"
                                  : st.active
                                  ? "bg-primary/10 text-primary border border-primary/30 font-bold ring-1 ring-primary/20"
                                  : "bg-surface-container text-on-surface-variant/60 border border-outline-variant/20"
                              }`}
                            >
                              {st.completed ? (
                                <span className="material-symbols-outlined text-[13px] text-emerald-600">check</span>
                              ) : st.active ? (
                                <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
                              ) : null}
                              <span>{st.name}</span>
                            </span>
                            {i < stages.length - 1 && (
                              <span className="text-on-surface-variant/40 text-xs">→</span>
                            )}
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>
                <div className="flex items-center gap-2.5">
                  <span className={`px-3 py-1 rounded-full font-label-caps text-[11px] font-bold border ${getStatusBadgeClass(fulfillment.status)}`}>
                    {formatStatusLabel(fulfillment.status)}
                  </span>
                  <button
                    type="button"
                    onClick={handleDownloadPackingSlip}
                    disabled={downloadingPackingSlip}
                    className="px-3.5 py-2 bg-surface-container-high border border-outline-variant/30 text-on-surface rounded-lg font-mono text-xs uppercase font-bold hover:bg-surface-container transition-colors flex items-center gap-1.5 cursor-pointer min-h-[38px] shadow-2xs disabled:opacity-60"
                    title="Download Warehouse Packing Slip PDF"
                  >
                    <span className={`material-symbols-outlined text-[16px] ${downloadingPackingSlip ? "animate-spin text-primary" : ""}`}>
                      {downloadingPackingSlip ? "sync" : "description"}
                    </span>
                    <span>{downloadingPackingSlip ? "Generating..." : "Packing Slip PDF"}</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {canManageOrdersAction && ['UNALLOCATED', 'ALLOCATED'].includes(fulfillment.status) && (
                  <button
                    onClick={handlePickFulfillment}
                    disabled={statusLoading}
                    className="px-4 py-2 bg-primary text-on-primary rounded-lg font-label-caps text-xs hover:opacity-90 transition-opacity flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                  >
                    <span className={`material-symbols-outlined text-[16px] ${operationAction === "pick" ? "animate-spin" : ""}`}>
                      {operationAction === "pick" ? "sync" : "inventory_2"}
                    </span>
                    <span>{operationAction === "pick" ? "Picking Items..." : "1. Pick Items"}</span>
                  </button>
                )}

                {canManageOrdersAction && ['PICKED'].includes(fulfillment.status) && (
                  <button
                    onClick={handlePackFulfillment}
                    disabled={statusLoading}
                    className="px-4 py-2 bg-primary text-on-primary rounded-lg font-label-caps text-xs hover:opacity-90 transition-opacity flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                  >
                    <span className={`material-symbols-outlined text-[16px] ${operationAction === "pack" ? "animate-spin" : ""}`}>
                      {operationAction === "pack" ? "sync" : "package_2"}
                    </span>
                    <span>{operationAction === "pack" ? "Packing Package..." : "2. Confirm Packing"}</span>
                  </button>
                )}

                {canManageOrdersAction && ['PACKED'].includes(fulfillment.status) && (
                  <>
                    <button
                      onClick={() => handleQCFulfillment("PASSED")}
                      disabled={statusLoading}
                      className="px-4 py-2 bg-green-600 text-white rounded-lg font-label-caps text-xs hover:bg-green-700 transition-colors flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                    >
                      <span className={`material-symbols-outlined text-[16px] ${operationAction === "qc_pass" ? "animate-spin" : ""}`}>
                        {operationAction === "qc_pass" ? "sync" : "verified"}
                      </span>
                      <span>{operationAction === "qc_pass" ? "Verifying QC Pass..." : "3. QC Pass"}</span>
                    </button>
                    <button
                      onClick={() => handleQCFulfillment("FAILED")}
                      disabled={statusLoading}
                      className="px-4 py-2 bg-error-container/20 text-error border border-error/20 rounded-lg font-label-caps text-xs hover:bg-error-container/30 transition-colors flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                    >
                      <span className={`material-symbols-outlined text-[16px] ${operationAction === "qc_fail" ? "animate-spin" : ""}`}>
                        {operationAction === "qc_fail" ? "sync" : "dangerous"}
                      </span>
                      <span>{operationAction === "qc_fail" ? "Failing QC..." : "3. QC Fail"}</span>
                    </button>
                  </>
                )}

                {canManageOrdersAction && ['QC_PASSED'].includes(fulfillment.status) && (
                  <button
                    onClick={handleReadyToShipFulfillment}
                    disabled={statusLoading}
                    className="px-4 py-2 bg-primary text-on-primary rounded-lg font-label-caps text-xs hover:opacity-90 transition-opacity flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                  >
                    <span className={`material-symbols-outlined text-[16px] ${operationAction === "ready_to_ship" ? "animate-spin" : ""}`}>
                      {operationAction === "ready_to_ship" ? "sync" : "local_shipping"}
                    </span>
                    <span>{operationAction === "ready_to_ship" ? "Marking Ready..." : "4. Mark Ready to Ship"}</span>
                  </button>
                )}

                {['READY_TO_SHIP', 'HANDED_OVER'].includes(fulfillment.status) && (
                  <span className="text-xs text-on-surface-variant flex items-center gap-1.5 font-medium">
                    <span className="material-symbols-outlined text-green-600 text-[18px]">check_circle</span>
                    <span>Fulfillment Complete ({formatStatusLabel(fulfillment.status)})</span>
                  </span>
                )}

                {!['READY_TO_SHIP', 'HANDED_OVER'].includes(fulfillment.status) && !shipment && (() => {
                  const isPaid = order.paymentStatus === "PAID";
                  const isRunningQuick = operationAction === "quick_ready_to_ship";
                  return (
                    <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
                      {canManageOrdersAction && (
                        <>
                          <button
                            type="button"
                            onClick={handleQuickReadyToShip}
                            disabled={statusLoading || !isPaid}
                            title={
                              !isPaid
                                ? "Payment must be PAID first"
                                : "Run Pick, Pack, QC Pass, and Ready to Ship in one click"
                            }
                            className="px-4 py-2 bg-emerald-600 text-white rounded-lg font-label-caps text-xs hover:bg-emerald-700 transition-[background-color,transform,opacity] duration-150 ease-out active:scale-[0.97] flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                          >
                            <span className={`material-symbols-outlined text-[16px] ${isRunningQuick ? "animate-spin" : ""}`}>
                              {isRunningQuick ? "sync" : "bolt"}
                            </span>
                            <span>
                              {isRunningQuick
                                ? quickReadyProgress || "Picking…"
                                : "Quick Ready to Ship"}
                            </span>
                          </button>
                          {!isPaid && (
                            <span className="text-[11px] font-mono text-amber-700 dark:text-amber-300">
                              Payment must be PAID first
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          )}

          {actionError && (
            <div className="p-4 bg-error-container/20 text-error rounded-md flex items-center gap-2 border border-error/20 font-body-sm">
              <span className="material-symbols-outlined">error</span>
              {actionError}
            </div>
          )}

          {/* NimbusPost Multi-Courier Rate Comparison (Available only when Fulfillment is READY_TO_SHIP and no shipment exists) */}
          {fulfillment && fulfillment.status === 'READY_TO_SHIP' && !shipment && (
            <NimbusPostCourierComparison
              orderId={orderId}
              destinationPostalCode={order.shippingAddress?.postalCode}
              fulfillment={fulfillment}
              onPackageConfirmed={fetchOrder}
              canManageOrders={canManageOrdersAction}
            />
          )}

          {/* Guidance banner when fulfillment has not yet reached READY_TO_SHIP */}
          {fulfillment && fulfillment.status !== 'READY_TO_SHIP' && !shipment && ['CONFIRMED', 'PROCESSING'].includes(order.status) && (
            <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-2xl p-4 sm:p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-mono">
              <div className="flex items-center gap-3">
                <span className="material-symbols-outlined text-primary text-[22px]">compare_arrows</span>
                <div>
                  <p className="font-bold text-on-surface uppercase tracking-wide">
                    NimbusPost Multi-Courier Comparison (Locked)
                  </p>
                  <p className="text-[11px] text-on-surface-variant mt-0.5">
                    Rate comparison activates automatically once warehouse fulfillment reaches <strong className="text-primary">READY_TO_SHIP</strong>. Current stage: <span className="font-bold uppercase text-on-surface">{formatStatusLabel(fulfillment.status)}</span>.
                  </p>
                </div>
              </div>
              <span className="px-2.5 py-1 bg-surface-container-high rounded text-[10px] font-bold uppercase text-neutral-600 self-start sm:self-center shrink-0">
                Step 4: Ready to Ship Required
              </span>
            </div>
          )}

          {/* Order Items */}
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/20 overflow-hidden shadow-xs">
            <div className="p-4 border-b border-outline-variant/20 bg-surface-bright flex justify-between items-center">
              <h3 className="font-headline-sm text-headline-sm text-on-surface">Order Items</h3>
              <span className="font-label-caps text-label-caps text-on-surface-variant font-medium">
                {order.items.length} {order.items.length === 1 ? 'Item' : 'Items'}
              </span>
            </div>
            <div className="p-4 space-y-4">
              {order.items.map((item: any, i: number) => {
                const variantImg = getItemVariantImage(item);
                const isItemCancelled = (item.cancelledQuantity || 0) >= item.quantity;
                return (
                  <div key={i} className="flex flex-col sm:flex-row items-start gap-4 pb-4 border-b border-outline-variant/20 last:border-0 last:pb-0">
                    <div
                      onClick={() => handleOpenInspect(item)}
                      className="w-20 h-24 bg-surface-container-low rounded border border-outline-variant/20 overflow-hidden shrink-0 relative cursor-pointer group/img hover:border-primary transition-all"
                      title="Click to verify product specs and inventory"
                    >
                      {variantImg ? (
                        <Image src={variantImg} alt={item.productName} fill className="object-cover group-hover/img:scale-105 transition-transform" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-outline">
                          <span className="material-symbols-outlined">image</span>
                        </div>
                      )}
                      <span className="absolute inset-0 bg-black/30 opacity-0 group-hover/img:opacity-100 flex items-center justify-center text-white transition-opacity">
                        <span className="material-symbols-outlined text-[20px]">zoom_in</span>
                      </span>
                    </div>
                    <div className="flex-1 min-w-0 w-full">
                      <div className="flex justify-between items-start gap-2">
                        <div className="min-w-0">
                          <h4
                            onClick={() => handleOpenInspect(item)}
                            className="font-headline-sm text-[16px] text-on-surface truncate pr-2 hover:text-primary cursor-pointer transition-colors"
                            title="Click to verify product details"
                          >
                            {item.productName}
                          </h4>
                          <div className="flex flex-wrap items-center gap-2 mt-2">
                            <span className="px-2.5 py-0.5 bg-surface-container-high rounded text-[11px] font-mono text-on-surface">
                              Size: {item.selectedSize}
                            </span>
                            <span className="px-2.5 py-0.5 bg-surface-container-high rounded text-[11px] font-mono text-on-surface">
                              Color: {item.selectedColor}
                            </span>
                            {item.cancelledQuantity && item.cancelledQuantity > 0 ? (
                              <span className={`px-2.5 py-0.5 rounded text-[10px] font-mono font-bold ${
                                item.cancelledQuantity >= item.quantity
                                  ? 'bg-error-container/20 text-error border border-error/20'
                                  : 'bg-amber-100 text-amber-800 border border-amber-300'
                              }`}>
                                {item.cancelledQuantity >= item.quantity
                                  ? 'CANCELLED'
                                  : `CANCELLED: ${item.cancelledQuantity}/${item.quantity}`}
                              </span>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => handleOpenInspect(item)}
                              className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-primary/10 hover:bg-primary hover:text-white text-primary rounded font-label-caps text-[10px] font-bold transition-colors cursor-pointer"
                              title="Verify ordered variant against live catalog & warehouse inventory"
                            >
                              <span className="material-symbols-outlined text-[13px]">inventory_2</span>
                              <span>Verify Variant Stock</span>
                            </button>
                            {canManageOrdersAction && canRefundAction && ['PENDING', 'CONFIRMED', 'PROCESSING'].includes(order.status) && (item.quantity - (item.cancelledQuantity || 0) > 0) && (
                              <button
                                type="button"
                                onClick={() => handleOpenCancelItemsModal(item._id)}
                                className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-error-container/10 hover:bg-error-container/20 text-error rounded font-label-caps text-[10px] font-bold transition-colors cursor-pointer"
                                title="Cancel remaining quantity of this item"
                              >
                                <span className="material-symbols-outlined text-[13px]">cancel</span>
                                <span>Cancel Item</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Clean Grouped Pricing Block */}
                      <div className="mt-3 p-3 bg-surface-container-low/60 rounded-lg border border-outline-variant/20 flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
                        <div>
                          <span className="text-[10px] text-on-surface-variant uppercase font-bold tracking-wider block">Unit Price</span>
                          <span className={`font-bold text-sm ${isItemCancelled ? 'line-through text-outline' : 'text-on-surface'}`}>
                            ₹{item.unitPrice.toLocaleString('en-IN')}
                          </span>
                          {item.cancelledValue ? (
                            <span className="text-[10px] font-mono text-error block">Refunded: ₹{item.cancelledValue}</span>
                          ) : null}
                        </div>
                        <div>
                          <span className="text-[10px] text-on-surface-variant uppercase font-bold tracking-wider block">Quantity</span>
                          <span className="font-bold text-sm text-on-surface">
                            {item.quantity} unit{item.quantity > 1 ? "s" : ""}
                            {item.cancelledQuantity && item.cancelledQuantity > 0 ? (
                              <span className="text-error text-xs font-medium ml-1">
                                ({item.quantity - item.cancelledQuantity} active, {item.cancelledQuantity} cancelled)
                              </span>
                            ) : null}
                          </span>
                        </div>
                        <div className="text-right">
                          <span className="text-[10px] text-on-surface-variant uppercase font-bold tracking-wider block">Total</span>
                          <span className={`font-bold text-base text-primary ${isItemCancelled ? 'line-through text-outline' : ''}`}>
                            ₹{item.lineTotal.toLocaleString('en-IN')}
                          </span>
                        </div>
                      </div>

                      {order.paymentStatus !== "PAID" && order.status !== "CANCELLED" && canManageOrdersAction && (
                        <div className="pt-2 space-y-2.5">
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={handleSyncPaymentFromRazorpay}
                              disabled={syncingPayment || markingPaid}
                              className="flex-1 min-w-[180px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-primary text-on-primary text-xs font-bold hover:bg-primary/90 transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] disabled:opacity-50 cursor-pointer"
                            >
                              <span className={`material-symbols-outlined text-[16px] ${syncingPayment ? "animate-spin" : ""}`}>
                                {syncingPayment ? "progress_activity" : "sync"}
                              </span>
                              <span>{syncingPayment ? "Verifying Razorpay..." : "Verify & Sync Razorpay"}</span>
                            </button>

                            {adminPerms?.isSuperAdmin && (
                              <button
                                type="button"
                                onClick={() => setShowManualPayForm((prev) => !prev)}
                                disabled={syncingPayment || markingPaid}
                                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-outline-variant text-on-surface bg-surface-container-low hover:bg-surface-container text-xs font-semibold transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] disabled:opacity-50 cursor-pointer"
                              >
                                <span className="material-symbols-outlined text-[16px]">payments</span>
                                <span>{showManualPayForm ? "Cancel Manual" : "Mark Paid Manually"}</span>
                              </button>
                            )}
                          </div>

                          {showManualPayForm && adminPerms?.isSuperAdmin && (
                            <form onSubmit={handleManualMarkPaid} className="p-3.5 rounded-lg border border-amber-300 bg-amber-50/70 dark:bg-amber-950/30 dark:border-amber-800 space-y-2.5 text-xs">
                              <div className="flex items-center justify-between">
                                <span className="font-mono font-bold uppercase text-[11px] text-amber-900 dark:text-amber-200">
                                  Super Admin Manual Payment
                                </span>
                                <span className="font-mono text-[10px] text-amber-800 dark:text-amber-300">Audit Logged</span>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <div>
                                  <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">Mode</label>
                                  <select
                                    value={manualPayMode}
                                    onChange={(e) => setManualPayMode(e.target.value as "UPI" | "BANK_TRANSFER" | "CASH" | "RAZORPAY_MANUAL")}
                                    className="w-full px-2.5 py-1.5 rounded border border-outline-variant bg-surface text-on-surface font-mono text-xs"
                                  >
                                    <option value="UPI">UPI</option>
                                    <option value="BANK_TRANSFER">Bank Transfer (NEFT/IMPS)</option>
                                    <option value="CASH">Cash</option>
                                    <option value="RAZORPAY_MANUAL">Razorpay (Manual Ref)</option>
                                  </select>
                                </div>
                                <div>
                                  <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">UTR / Reference ID *</label>
                                  <input
                                    type="text"
                                    required
                                    minLength={4}
                                    value={manualPayRef}
                                    onChange={(e) => setManualPayRef(e.target.value)}
                                    placeholder="e.g. UTR4123987654"
                                    className="w-full px-2.5 py-1.5 rounded border border-outline-variant bg-surface text-on-surface font-mono text-xs"
                                  />
                                </div>
                              </div>
                              <div>
                                <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">Notes (Optional)</label>
                                <input
                                  type="text"
                                  value={manualPayNotes}
                                  onChange={(e) => setManualPayNotes(e.target.value)}
                                  placeholder="e.g. Received on store UPI QR"
                                  className="w-full px-2.5 py-1.5 rounded border border-outline-variant bg-surface text-on-surface text-xs"
                                />
                              </div>
                              <button
                                type="submit"
                                disabled={markingPaid}
                                className="w-full py-2 rounded bg-neutral-900 text-white font-bold text-xs hover:bg-neutral-800 transition-colors disabled:opacity-50 cursor-pointer"
                              >
                                {markingPaid ? "Marking as PAID..." : `Confirm ₹${order.total.toLocaleString("en-IN")} Paid`}
                              </button>
                            </form>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Logistics & Tracking Card */}
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/20 p-5 shadow-xs">
            <h3 className="font-headline-sm text-[16px] text-on-surface mb-4">Logistics</h3>
            
            {shipment ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-label-caps text-[10px] text-on-surface-variant mb-1 uppercase font-bold tracking-wider">Shipping Courier</p>
                    <p className="font-headline-sm text-[15px] font-bold text-on-surface truncate">{shipment.carrier}</p>
                    
                    {/* AWB with copy button */}
                    <div className="flex items-center gap-2 mt-1.5">
                      <span className="font-mono text-xs font-bold text-primary select-all">
                        AWB: {shipment.awbNumber || shipment.trackingNumber}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopyAwb(shipment.awbNumber || shipment.trackingNumber)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-primary/10 hover:bg-primary/20 text-primary text-[10px] font-mono transition-colors cursor-pointer"
                        title="Copy AWB to clipboard"
                      >
                        <span className="material-symbols-outlined text-[13px]">
                          {copiedAwb ? "check" : "content_copy"}
                        </span>
                        <span>{copiedAwb ? "Copied" : "Copy"}</span>
                      </button>
                    </div>
                  </div>
                  <span className={`shrink-0 px-2.5 py-1 rounded font-label-caps text-[10px] font-bold border ${getStatusBadgeClass(shipment.status)}`}>
                    {formatStatusLabel(shipment.status)}
                  </span>
                </div>

                {shipment.pickupRequestedAt && (
                  <p className="font-mono text-[10px] text-on-surface-variant leading-relaxed">
                    Pickup requested: {formatIstDateTime(shipment.pickupRequestedAt)} IST
                    {shipment.pickupId ? ` · ID ${shipment.pickupId}` : ""}
                  </p>
                )}

                {shipmentNotice && (
                  <div className="p-2.5 bg-green-50 text-green-800 border border-green-200 rounded-lg text-[11px] font-mono flex items-start gap-1.5">
                    <span className="material-symbols-outlined text-[16px] shrink-0">check_circle</span>
                    <span>{shipmentNotice}</span>
                  </div>
                )}

                {shipmentActionError && (
                  <div className="p-2.5 bg-red-50 text-red-700 border border-red-200 rounded-lg text-[11px] font-mono flex items-start gap-1.5">
                    <span className="material-symbols-outlined text-[16px] shrink-0">error</span>
                    <span>{shipmentActionError}</span>
                  </div>
                )}

                {canSchedulePickup && (
                  <div className="p-3 bg-surface-container-low/60 border border-outline-variant/30 rounded-lg space-y-2">
                    <label htmlFor="pickup-date" className="block font-label-caps text-[10px] font-bold text-on-surface-variant uppercase tracking-wider">
                      Courier pickup date
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        id="pickup-date"
                        type="date"
                        value={pickupDate}
                        min={istDateInputValue(0)}
                        onChange={(e) => setPickupDate(e.target.value)}
                        disabled={shipmentAction !== null}
                        className="flex-1 min-w-0 min-h-[38px] px-3 py-2 bg-surface-bright border border-outline-variant/30 rounded-lg font-mono text-xs text-on-surface focus:outline-none focus:border-primary disabled:opacity-50"
                      />
                      {canManageOrdersAction && (
                        <button
                          type="button"
                          onClick={handleRequestPickup}
                          disabled={shipmentAction !== null || !pickupDate}
                          className="min-h-[38px] px-4 py-2 bg-primary text-on-primary rounded-lg font-label-caps text-[11px] uppercase font-bold hover:opacity-90 transition-opacity disabled:opacity-50 flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <span className={`material-symbols-outlined text-[16px] ${shipmentAction === "pickup" ? "animate-spin" : ""}`}>
                            {shipmentAction === "pickup" ? "sync" : "event_available"}
                          </span>
                          {shipmentAction === "pickup"
                            ? "Requesting..."
                            : shipment.status === "PICKUP_REQUESTED"
                            ? "Re-schedule Pickup"
                            : "Schedule Pickup"}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Routine Logistics Buttons: Clearly Separated */}
                <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                  {shipment.provider === "nimbuspost" ? (
                    <div className="flex-1 flex flex-col gap-1">
                      <button
                        type="button"
                        onClick={() => handleDownloadShippingLabel("4x6")}
                        disabled={downloadingLabel}
                        className="w-full min-h-[40px] px-3.5 py-2 bg-surface-bright border border-outline-variant/30 text-on-surface rounded-lg font-mono text-xs uppercase font-bold hover:bg-surface-container transition-[background-color,transform,opacity] duration-150 ease-out active:scale-[0.97] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 shadow-2xs"
                      >
                        <span className={`material-symbols-outlined text-[18px] ${downloadingLabel ? "animate-spin text-primary" : ""}`}>
                          {downloadingLabel ? "sync" : "label"}
                        </span>
                        <span className="whitespace-nowrap">
                          {downloadingLabel ? "Downloading Label..." : "Print Shipping Label (NimbusPost PDF)"}
                        </span>
                      </button>
                      <span className="text-[10px] font-mono text-on-surface-variant">
                        Carrier PDF size is controlled by NimbusPost.
                      </span>
                    </div>
                  ) : (
                    <div className="flex-1 flex items-center gap-2">
                      <div
                        className="inline-flex rounded-lg border border-outline-variant/30 bg-surface-container-low p-0.5 shrink-0"
                        role="group"
                        aria-label="Shipping label size"
                      >
                        {(["4x6", "A4"] as const).map((sz) => (
                          <button
                            key={sz}
                            type="button"
                            onClick={() => setLabelSize(sz)}
                            disabled={downloadingLabel}
                            aria-pressed={labelSize === sz}
                            className={`px-2.5 py-1.5 rounded-md font-mono text-[11px] font-bold uppercase transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] cursor-pointer ${
                              labelSize === sz
                                ? "bg-primary text-on-primary shadow-2xs"
                                : "text-on-surface-variant hover:text-on-surface"
                            }`}
                          >
                            {sz === "4x6" ? "4×6" : "A4"}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDownloadShippingLabel(labelSize)}
                        disabled={downloadingLabel}
                        className="flex-1 min-h-[40px] px-3.5 py-2 bg-surface-bright border border-outline-variant/30 text-on-surface rounded-lg font-mono text-xs uppercase font-bold hover:bg-surface-container transition-[background-color,transform,opacity] duration-150 ease-out active:scale-[0.97] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 shadow-2xs"
                      >
                        <span className={`material-symbols-outlined text-[18px] ${downloadingLabel ? "animate-spin text-primary" : ""}`}>
                          {downloadingLabel ? "sync" : "label"}
                        </span>
                        <span className="whitespace-nowrap">
                          {downloadingLabel ? "Downloading Label..." : `Print Shipping Label (${labelSize})`}
                        </span>
                      </button>
                    </div>
                  )}

                  {canManageOrdersAction && shipmentProviderIsIntegrated && shipment.status !== "CANCELLED" && (
                    <button
                      type="button"
                      onClick={handleRefreshTracking}
                      disabled={shipmentAction !== null}
                      className="flex-1 min-h-[40px] px-3.5 py-2 bg-surface-bright border border-outline-variant/30 text-on-surface rounded-lg font-mono text-xs uppercase font-bold hover:bg-surface-container transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-2xs"
                    >
                      <span className={`material-symbols-outlined text-[18px] ${shipmentAction === "tracking" ? "animate-spin" : ""}`}>
                        {shipmentAction === "tracking" ? "sync" : "refresh"}
                      </span>
                      <span className="whitespace-nowrap">
                        {shipmentAction === "tracking" ? "Refreshing..." : "Refresh Tracking"}
                      </span>
                    </button>
                  )}
                </div>

                {/* Tracking History Accordion with Collapsed 1-Line Preview */}
                {trackingHistory.length > 0 && (
                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => setShowTrackingHistory((current) => !current)}
                      aria-expanded={showTrackingHistory}
                      className="w-full flex items-center justify-between gap-2 text-left font-label-caps text-[11px] font-bold uppercase tracking-wider text-on-surface-variant hover:text-on-surface cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-[16px]">local_shipping</span>
                        <span>Tracking History ({trackingHistory.length})</span>
                      </div>
                      <span className="material-symbols-outlined text-[18px]">
                        {showTrackingHistory ? "expand_less" : "expand_more"}
                      </span>
                    </button>

                    {/* 1-line latest tracking preview when collapsed */}
                    {!showTrackingHistory && (
                      <div className="mt-2 px-3 py-2 bg-surface-container-low rounded-lg border border-outline-variant/20 text-[11px] font-mono flex items-center justify-between text-on-surface-variant">
                        <div className="flex items-center gap-2 min-w-0 truncate">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${latestTrackingVisual.dotClass}`} />
                          <span className="font-bold text-on-surface shrink-0">
                            {formatStatusLabel(trackingHistory[0]?.status)}:
                          </span>
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-primary text-on-primary font-label-caps text-[9px] font-bold uppercase tracking-wider leading-none shrink-0">
                            Latest
                          </span>
                          <span className="truncate">{trackingHistory[0]?.description}</span>
                        </div>
                        <span className="text-[10px] text-outline shrink-0 ml-2 tabular-nums">
                          {formatIstDateTime(trackingHistory[0]?.timestamp)} IST
                        </span>
                      </div>
                    )}

                    {showTrackingHistory && (
                      <div className="mt-3 space-y-4 max-h-64 overflow-y-auto">
                        {groupedTrackingHistory.map((group) => (
                          <div key={group.dateLabel}>
                            <p className="font-label-caps text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
                              {group.dateLabel}
                            </p>
                            <ol className="mt-2 space-y-3 border-l-2 border-outline-variant/30 pl-3 pr-2 ml-1.5">
                              {group.items.map(({ event, index }) => {
                                const isLatest = index === 0;
                                const visual = getTrackingEventStatusVisual(event.status);
                                return (
                                  <li
                                    key={event.providerEventId || `${event.status}-${index}`}
                                    className="relative font-mono text-[11px]"
                                  >
                                    <span
                                      className={`absolute rounded-full ${visual.dotClass} ${
                                        isLatest
                                          ? "-left-[19px] top-1.5 w-3 h-3"
                                          : "-left-[17px] top-1 w-2 h-2"
                                      }`}
                                    />
                                    <div
                                      className={
                                        isLatest
                                          ? "bg-surface-container-low rounded-lg px-2 py-1 -mx-2"
                                          : undefined
                                      }
                                    >
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        {visual.icon && (
                                          <span
                                            className={`material-symbols-outlined text-[14px] leading-none shrink-0 ${visual.textClass}`}
                                          >
                                            {visual.icon}
                                          </span>
                                        )}
                                        <span className={`font-bold ${visual.textClass}`}>
                                          {formatStatusLabel(event.status)}
                                        </span>
                                        {isLatest && (
                                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-primary text-on-primary font-label-caps text-[9px] font-bold uppercase tracking-wider leading-none shrink-0">
                                            Latest
                                          </span>
                                        )}
                                      </div>
                                      <p className="text-on-surface-variant">{event.description}</p>
                                      <p className="text-[10px] text-outline mt-0.5 tabular-nums">
                                        {formatIstDateTime(event.timestamp)} IST
                                        {event.location ? ` · ${event.location}` : ""}
                                      </p>
                                    </div>
                                  </li>
                                );
                              })}
                            </ol>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Cancel Shipment: Demoted & Positioned Safely at Bottom */}
                {canManageOrdersAction && canCancelShipment && (
                  <div className="pt-3 mt-3 border-t border-outline-variant/20 flex justify-end">
                    <button
                      type="button"
                      onClick={handleCancelShipment}
                      disabled={shipmentAction !== null}
                      className="text-[11px] font-mono text-error/70 hover:text-error hover:underline flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer p-1"
                      title="Cancel courier shipment with delivery provider"
                    >
                      <span className={`material-symbols-outlined text-[15px] ${shipmentAction === "cancel" ? "animate-spin" : ""}`}>
                        {shipmentAction === "cancel" ? "sync" : "cancel"}
                      </span>
                      <span>{shipmentAction === "cancel" ? "Cancelling Shipment..." : "Cancel Shipment"}</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <p className="font-body-sm text-[13px] text-on-surface-variant italic">No shipment tracking data created yet.</p>
            )}
          </div>

          {/* Internal Staff Notes (Admin-Only) */}
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/20 p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-outline-variant/20">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-primary text-[20px]">sticky_note_2</span>
                <h3 className="font-headline-sm text-[16px] text-on-surface">Internal Staff Notes</h3>
              </div>
              <span className="px-2 py-0.5 rounded bg-surface-container-high border border-outline-variant/30 font-mono text-[10px] uppercase font-bold text-on-surface-variant">
                Staff Only · Hidden from customer
              </span>
            </div>

            {canManageOrdersAction && (
              <form onSubmit={handleAddStaffNote} className="space-y-2.5">
              <textarea
                rows={2}
                value={staffNoteInput}
                onChange={(e) => setStaffNoteInput(e.target.value)}
                maxLength={2000}
                placeholder="Add an internal note for warehouse or support staff (e.g., Customer called, deliver after 5 PM)..."
                disabled={savingStaffNote}
                className="w-full px-3 py-2 bg-surface-container-low border border-outline-variant/40 rounded-lg font-body-sm text-[13px] text-on-surface placeholder:text-on-surface-variant/60 focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60"
              />
              {staffNoteError && (
                <p className="text-xs text-error font-mono">{staffNoteError}</p>
              )}
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingStaffNote || !staffNoteInput.trim()}
                  className="px-4 py-2 bg-primary text-on-primary rounded-lg font-mono text-xs uppercase font-bold hover:opacity-90 transition-[opacity,transform] duration-150 ease-out active:scale-[0.97] flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <span className={`material-symbols-outlined text-[16px] ${savingStaffNote ? "animate-spin" : ""}`}>
                    {savingStaffNote ? "sync" : "add_comment"}
                  </span>
                  <span>{savingStaffNote ? "Saving Note..." : "Add Note"}</span>
                </button>
              </div>
            </form>
            )}

            {(() => {
              const staffNotes = [...(order.staffNotes || [])].sort(
                (a: any, b: any) =>
                  new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
              );
              if (staffNotes.length === 0) {
                return (
                  <p className="font-body-sm text-[13px] text-on-surface-variant italic">
                    No internal staff notes yet.
                  </p>
                );
              }
              return (
                <ul className="space-y-2.5">
                  {staffNotes.map((note: any, idx: number) => (
                    <li
                      key={note._id || `${note.createdAt}-${idx}`}
                      className="p-3 bg-surface-container-low/70 border border-outline-variant/25 rounded-lg space-y-1.5"
                    >
                      <p className="font-body-sm text-[13px] text-on-surface whitespace-pre-wrap break-words">
                        {note.text}
                      </p>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-on-surface-variant">
                        <span className="font-semibold text-on-surface">
                          {note.createdBy?.name || "Admin"}
                        </span>
                        <span>{formatIstDateTime(note.createdAt)} IST</span>
                      </div>
                    </li>
                  ))}
                </ul>
              );
            })()}
          </div>
        </div>

        {/* Secondary Context & Financials Column (Right - 5 cols) */}
        <div className="lg:col-span-5 xl:col-span-5 space-y-6 lg:sticky lg:top-6">
          {/* Customer Card */}
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/20 p-5 shadow-xs">
            <div className="flex justify-between items-center mb-4">
              <h3 className="font-headline-sm text-[16px] text-on-surface">Customer</h3>
              <Link
                href={`/admin/customers/${order.userId?._id}`}
                className="inline-flex items-center gap-1 text-[11px] font-mono text-primary hover:underline"
                title="View customer profile"
              >
                <span>View Profile</span>
                <span className="material-symbols-outlined text-[14px]">arrow_outward</span>
              </Link>
            </div>
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-surface-container-highest flex items-center justify-center text-on-surface font-headline-sm font-bold uppercase">
                {order.userId?.name?.substring(0, 2) || "U"}
              </div>
              <div>
                <p className="font-headline-sm text-[15px] text-on-surface">{order.userId?.name || "Unknown Customer"}</p>
                <p className="text-xs text-on-surface-variant font-mono">{order.userId?.email}</p>
              </div>
            </div>
            <div className="space-y-2 font-body-sm text-[13px] text-on-surface pt-2 border-t border-outline-variant/20">
              {(order.shippingAddress?.phone || order.userId?.phone) && (
                <div className="flex flex-wrap items-center gap-2 font-mono text-on-surface">
                  <span className="material-symbols-outlined text-[16px] text-on-surface-variant">phone</span>
                  <span>{formatPhoneNumber(order.shippingAddress?.phone || order.userId?.phone)}</span>
                  <PhoneActionLinks
                    phone={order.shippingAddress?.phone || order.userId?.phone}
                    orderId={order._id}
                    orderNumber={order.orderNumber}
                    customerName={order.shippingAddress?.fullName || order.userId?.name}
                    items={order.items}
                  />
                </div>
              )}
            </div>
          </div>

          {/* Shipping Address */}
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/20 p-5 shadow-xs">
            <h3 className="font-headline-sm text-[16px] text-on-surface mb-3">Shipping Address</h3>
            <div className="font-body-sm text-[13px] text-on-surface space-y-1.5 leading-relaxed">
              <p className="font-bold text-on-surface">{order.shippingAddress.fullName}</p>
              <p className="text-on-surface">{cleanAddressLine(order.shippingAddress.addressLine1)}</p>
              {order.shippingAddress.addressLine2 && <p className="text-on-surface">{cleanAddressLine(order.shippingAddress.addressLine2)}</p>}
              <p className="text-on-surface">{formatCityStatePin(order.shippingAddress)}</p>
              <p className="text-on-surface">{order.shippingAddress.country}</p>
              {order.shippingAddress.phone && (
                <div className="text-on-surface font-mono pt-1 flex flex-wrap items-center gap-1.5">
                  <span className="material-symbols-outlined text-[15px] text-on-surface-variant">call</span>
                  <span>{formatPhoneNumber(order.shippingAddress.phone)}</span>
                  <PhoneActionLinks
                    phone={order.shippingAddress.phone}
                    orderId={order._id}
                    orderNumber={order.orderNumber}
                    customerName={order.shippingAddress?.fullName || order.userId?.name}
                    items={order.items}
                  />
                </div>
              )}
              {order.shippingAddress.alternatePhone && (
                <div className="text-on-surface font-mono text-xs flex flex-wrap items-center gap-1.5">
                  <span className="material-symbols-outlined text-[15px] text-on-surface-variant">call</span>
                  <span>Alt Phone: {formatPhoneNumber(order.shippingAddress.alternatePhone)}</span>
                  <PhoneActionLinks
                    phone={order.shippingAddress.alternatePhone}
                    orderId={order._id}
                    orderNumber={order.orderNumber}
                    customerName={order.shippingAddress?.fullName || order.userId?.name}
                    items={order.items}
                  />
                </div>
              )}
            </div>
          </div>

          {/* Financials & Payment Summary */}
          {(() => {
            const settledRefunds = (refunds || []).filter((r: any) => r.status === "PROCESSED");
            const pendingRefunds = (refunds || []).filter((r: any) => ["PENDING", "PROCESSING", "UNKNOWN"].includes(r.status));

            const settledRefundAmount = settledRefunds.reduce((sum: number, r: any) => sum + (r.amount || 0), 0);
            const pendingRefundAmount = pendingRefunds.reduce((sum: number, r: any) => sum + (r.amount || 0), 0);

            // Authoritative settled refund amount
            const authoritativeSettled =
              payment?.refundedAmount != null && payment.refundedAmount > 0
                ? payment.refundedAmount
                : settledRefundAmount;

            const originalPaid = payment?.amount ?? (order.initialTotal ?? order.total);
            const netCaptured = Math.max(0, originalPaid - authoritativeSettled);
            const latestRefund = refunds?.[0];

            const hasPending = pendingRefunds.length > 0;
            const isFullySettled = authoritativeSettled >= order.total && order.total > 0;

            // Header badge calculation
            let badgeLabel = order.paymentStatus;
            let badgeClass = getStatusBadgeClass(order.paymentStatus);

            if (hasPending) {
              if (isFullySettled) {
                badgeLabel = "REFUNDED";
                badgeClass = "bg-indigo-50 text-indigo-700 border-indigo-200";
              } else if (authoritativeSettled > 0) {
                badgeLabel = `PARTIALLY REFUNDED (₹${pendingRefundAmount.toLocaleString("en-IN")} processing)`;
                badgeClass = "bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300";
              } else {
                badgeLabel = "REFUND PROCESSING";
                badgeClass = "bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300";
              }
            } else if (isFullySettled || order.paymentStatus === "REFUNDED") {
              badgeLabel = "REFUNDED";
              badgeClass = "bg-indigo-50 text-indigo-700 border-indigo-200";
            } else if (authoritativeSettled > 0) {
              badgeLabel = `PAID (₹${authoritativeSettled.toLocaleString("en-IN")} refunded)`;
              badgeClass = "bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300";
            } else if (order.paymentStatus === "PAID") {
              badgeLabel = "PAID";
              badgeClass = getStatusBadgeClass("PAID");
            }

            return (
              <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/20 overflow-hidden shadow-xs">
                <div className="p-4 border-b border-outline-variant/20 bg-surface-bright flex justify-between items-center">
                  <h3 className="font-headline-sm text-headline-sm text-on-surface">Financial Summary</h3>
                  <span className={`px-2.5 py-1 rounded font-label-caps text-[10px] font-bold border ${badgeClass}`}>
                    {formatStatusLabel(badgeLabel)}
                  </span>
                </div>
                <div className="p-6">
                  <div className="space-y-3 font-body-sm text-body-sm text-on-surface">
                    <div className="flex justify-between">
                      <span className="text-on-surface-variant">Subtotal</span>
                      <span>₹{order.subtotal.toLocaleString('en-IN')}</span>
                    </div>
                    {order.discount > 0 && (
                      <div className="flex justify-between text-secondary">
                        <span>Discount</span>
                        <span>-₹{order.discount.toLocaleString('en-IN')}</span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span className="text-on-surface-variant">Shipping</span>
                      <span>₹{order.shipping.toLocaleString('en-IN')}</span>
                    </div>
                    <div className="h-px bg-outline-variant/20 my-2"></div>
                    <div className="flex justify-between items-center pt-2">
                      <span className="font-headline-sm text-[16px]">Grand Total</span>
                      <span className="font-price-lg text-[24px]">₹{order.total.toLocaleString('en-IN')}</span>
                    </div>

                    {/* Payment Diagnostics Details */}
                    <div className="mt-4 pt-4 border-t border-outline-variant/20 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="font-label-caps text-[11px] font-bold text-on-surface-variant uppercase tracking-wider">
                          Payment Details
                        </span>
                        <span className="font-mono text-[10px] text-on-surface-variant/70">
                          {payment?.provider || (paymentAttempts && paymentAttempts.length > 0 ? "Razorpay" : "Online Gateway")}
                        </span>
                      </div>

                      <div className="p-3 bg-surface-container-low/60 rounded-lg border border-outline-variant/20 space-y-2 font-mono text-xs">
                        <div className="flex justify-between items-center">
                          <span className="text-on-surface-variant text-[11px]">Method:</span>
                          <span className="font-bold text-on-surface">
                            {order.paymentMethod || payment?.provider || "Razorpay / Prepaid"}
                          </span>
                        </div>

                        <div className="flex justify-between items-center">
                          <span className="text-on-surface-variant text-[11px]">Gateway:</span>
                          <span className="font-bold text-on-surface">
                            {payment?.provider || (paymentAttempts?.length ? "RAZORPAY" : "Razorpay")}
                          </span>
                        </div>

                        {(() => {
                          const displayPaymentRef =
                            payment?.manualReferenceId ||
                            payment?.razorpayPaymentId ||
                            paymentAttempts?.find((p: any) => p.razorpayPaymentId)?.razorpayPaymentId;
                          return displayPaymentRef ? (
                            <div className="flex justify-between items-center">
                              <span className="text-on-surface-variant text-[11px]">
                                {payment?.isOffline ? "Manual Ref:" : "Payment ID:"}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <span className="font-bold text-primary text-[11px] select-all">
                                  {displayPaymentRef}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleCopyPaymentId(displayPaymentRef)}
                                  className="p-1 hover:bg-surface-container rounded text-on-surface-variant transition-colors cursor-pointer"
                                  title={payment?.isOffline ? "Copy Reference ID" : "Copy Payment ID"}
                                >
                                  <span className="material-symbols-outlined text-[13px]">
                                    {copiedPaymentId ? "check" : "content_copy"}
                                  </span>
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex justify-between items-center text-on-surface-variant/60 text-[11px] italic">
                              <span>Payment ID:</span>
                              <span>Not available (Gateway ID pending)</span>
                            </div>
                          );
                        })()}

                        {paymentAttempts?.[0]?.razorpayOrderId && (
                          <div className="flex justify-between items-center">
                            <span className="text-on-surface-variant text-[11px]">Gateway Order:</span>
                            <span className="text-on-surface-variant font-mono text-[11px]">
                              {paymentAttempts[0].razorpayOrderId}
                            </span>
                          </div>
                        )}

                        <div className="flex justify-between items-center">
                          <span className="text-on-surface-variant text-[11px]">Paid At:</span>
                          <span className="text-on-surface text-[11px]">
                            {payment?.createdAt
                              ? `${formatIstDateTime(payment.createdAt)} IST`
                              : order.paymentStatus === "PAID"
                              ? `${formatIstDateTime(order.updatedAt)} IST`
                              : "Payment Pending"}
                          </span>
                        </div>
                      </div>

                      {order.paymentStatus !== "PAID" && order.status !== "CANCELLED" && canManageOrdersAction && (
                        <div className="pt-2 space-y-2.5">
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={handleSyncPaymentFromRazorpay}
                              disabled={syncingPayment || markingPaid}
                              className="flex-1 min-w-[180px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-primary text-on-primary text-xs font-bold hover:bg-primary/90 transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] disabled:opacity-50 cursor-pointer"
                            >
                              <span className={`material-symbols-outlined text-[16px] ${syncingPayment ? "animate-spin" : ""}`}>
                                {syncingPayment ? "progress_activity" : "sync"}
                              </span>
                              <span>{syncingPayment ? "Verifying Razorpay..." : "Verify & Sync Razorpay"}</span>
                            </button>

                            {adminPerms?.isSuperAdmin && (
                              <button
                                type="button"
                                onClick={() => setShowManualPayForm((prev) => !prev)}
                                disabled={syncingPayment || markingPaid}
                                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-outline-variant text-on-surface bg-surface-container-low hover:bg-surface-container text-xs font-semibold transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] disabled:opacity-50 cursor-pointer"
                              >
                                <span className="material-symbols-outlined text-[16px]">payments</span>
                                <span>{showManualPayForm ? "Cancel Manual" : "Mark Paid Manually"}</span>
                              </button>
                            )}
                          </div>

                          {showManualPayForm && adminPerms?.isSuperAdmin && (
                            <form onSubmit={handleManualMarkPaid} className="p-3.5 rounded-lg border border-amber-300 bg-amber-50/70 dark:bg-amber-950/30 dark:border-amber-800 space-y-2.5 text-xs">
                              <div className="flex items-center justify-between">
                                <span className="font-mono font-bold uppercase text-[11px] text-amber-900 dark:text-amber-200">
                                  Super Admin Manual Payment
                                </span>
                                <span className="font-mono text-[10px] text-amber-800 dark:text-amber-300">Audit Logged</span>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <div>
                                  <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">Mode</label>
                                  <select
                                    value={manualPayMode}
                                    onChange={(e) => setManualPayMode(e.target.value as "UPI" | "BANK_TRANSFER" | "CASH" | "RAZORPAY_MANUAL")}
                                    className="w-full px-2.5 py-1.5 rounded border border-outline-variant bg-surface text-on-surface font-mono text-xs"
                                  >
                                    <option value="UPI">UPI</option>
                                    <option value="BANK_TRANSFER">Bank Transfer (NEFT/IMPS)</option>
                                    <option value="CASH">Cash</option>
                                    <option value="RAZORPAY_MANUAL">Razorpay (Manual Ref)</option>
                                  </select>
                                </div>
                                <div>
                                  <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">UTR / Reference ID *</label>
                                  <input
                                    type="text"
                                    required
                                    minLength={4}
                                    value={manualPayRef}
                                    onChange={(e) => setManualPayRef(e.target.value)}
                                    placeholder="e.g. UTR4123987654"
                                    className="w-full px-2.5 py-1.5 rounded border border-outline-variant bg-surface text-on-surface font-mono text-xs"
                                  />
                                </div>
                              </div>
                              <div>
                                <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">Notes (Optional)</label>
                                <input
                                  type="text"
                                  value={manualPayNotes}
                                  onChange={(e) => setManualPayNotes(e.target.value)}
                                  placeholder="e.g. Received on store UPI QR"
                                  className="w-full px-2.5 py-1.5 rounded border border-outline-variant bg-surface text-on-surface text-xs"
                                />
                              </div>
                              <button
                                type="submit"
                                disabled={markingPaid}
                                className="w-full py-2 rounded bg-neutral-900 text-white font-bold text-xs hover:bg-neutral-800 transition-colors disabled:opacity-50 cursor-pointer"
                              >
                                {markingPaid ? "Marking as PAID..." : `Confirm ₹${order.total.toLocaleString("en-IN")} Paid`}
                              </button>
                            </form>
                          )}
                        </div>
                      )}
                    </div>

                    {authoritativeSettled > 0 && (
                      <div className="p-3 bg-neutral-50 border border-neutral-200 rounded-lg space-y-1.5 text-xs font-mono my-2 dark:bg-neutral-900/40 dark:border-neutral-800">
                        <div className="flex justify-between text-neutral-700 dark:text-neutral-300">
                          <span>Original amount paid:</span>
                          <strong>₹{originalPaid.toLocaleString("en-IN")}</strong>
                        </div>
                        <div className="flex justify-between text-red-600 dark:text-red-400">
                          <span>Refunded amount (Settled):</span>
                          <strong>
                            -₹{authoritativeSettled.toLocaleString("en-IN")}
                            {latestRefund?.processedAt || latestRefund?.createdAt ? ` (${new Date(latestRefund.processedAt || latestRefund.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })})` : ""}
                          </strong>
                        </div>
                        <div className="flex justify-between text-emerald-700 dark:text-emerald-300 font-bold border-t border-neutral-200/60 dark:border-neutral-800/60 pt-1">
                          <span>Net captured:</span>
                          <strong>₹{netCaptured.toLocaleString("en-IN")}</strong>
                        </div>
                      </div>
                    )}

                    {hasPending && (() => {
                      const allOfflinePending = pendingRefunds.every((r: any) => r.refundMode === 'OFFLINE_MANUAL');
                      return (
                      <div className="p-3 bg-amber-50/80 border border-amber-200 rounded-lg space-y-2 text-xs my-2 dark:bg-amber-950/30 dark:border-amber-800">
                        <div className="flex items-center justify-between text-amber-900 dark:text-amber-200 font-medium">
                          <div className="flex items-center gap-1.5">
                            <span className="inline-block w-2 h-2 rounded-full bg-amber-500 animate-pulse"></span>
                            <span>{allOfflinePending ? "Offline Refund Pending Payout:" : "Refund in Processing:"}</span>
                          </div>
                          <strong className="font-mono text-sm">₹{pendingRefundAmount.toLocaleString("en-IN")}</strong>
                        </div>
                        <p className="text-[11px] text-amber-800/80 dark:text-amber-300/80 leading-relaxed">
                          {allOfflinePending
                            ? "Refund has not been paid to the customer yet. Click 'Mark Refund Paid' below once transferred via UPI, Bank Transfer, or Cash."
                            : "Awaiting bank confirmation via Razorpay webhook. Status updates automatically once settled by the gateway."}
                        </p>
                        <div className="pt-1 flex items-center justify-between gap-2">
                          <span className="text-[10px] text-amber-700/70 dark:text-amber-400/70">
                            {latestRefund?.createdAt ? `Initiated: ${new Date(latestRefund.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}
                          </span>
                          {!allOfflinePending && canManageOrdersAction && canRefundAction && (
                            <button
                              type="button"
                              onClick={handleSyncRefunds}
                              disabled={syncingRefunds}
                              className="px-2.5 py-1 text-[11px] font-semibold bg-amber-200 hover:bg-amber-300 text-amber-900 rounded border border-amber-400/50 flex items-center gap-1 transition-colors disabled:opacity-50 cursor-pointer"
                            >
                              <span className={`material-symbols-outlined text-[14px] ${syncingRefunds ? 'animate-spin' : ''}`}>
                                sync
                              </span>
                              {syncingRefunds ? "Checking..." : "Sync Refund Status"}
                            </button>
                          )}
                        </div>
                        {syncRefundsMessage && (
                          <div className="p-2 bg-amber-100/90 rounded text-[11px] text-amber-900 font-medium border border-amber-300/50 mt-1">
                            {syncRefundsMessage}
                          </div>
                        )}
                      </div>
                      );
                    })()}

                    {refunds && refunds.length > 0 && (
                      <div className="pt-4 border-t border-outline-variant/20 space-y-2">
                        <div className="flex justify-between items-center">
                          <span className="font-label-caps text-[11px] font-bold text-on-surface-variant uppercase tracking-wider block">
                            Refunds Issued ({refunds.length})
                          </span>
                          {canManageOrdersAction && canRefundAction && hasPending && !syncingRefunds && (
                            <button
                              type="button"
                              onClick={handleSyncRefunds}
                              className="text-[11px] text-primary hover:underline flex items-center gap-0.5 cursor-pointer font-medium"
                              title="Sync refund status with Razorpay"
                            >
                              <span className="material-symbols-outlined text-[12px]">sync</span>
                              Sync with gateway
                            </button>
                          )}
                        </div>
                        {refunds.map((ref: any, idx: number) => {
                          const isProcessed = ref.status === 'PROCESSED';
                          const isFailed = ref.status === 'FAILED';
                          const badgeStyle = isProcessed
                            ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                            : isFailed
                            ? 'bg-rose-100 text-rose-800 border border-rose-300'
                            : 'bg-amber-100 text-amber-800 border border-amber-300';

                          return (
                            <div key={idx} className="flex justify-between items-center text-xs bg-surface-container/50 p-2.5 rounded-lg border border-outline-variant/10">
                              <div>
                                <span className={`font-semibold ${isFailed ? 'text-on-surface-variant line-through' : 'text-error'}`}>
                                  ₹{ref.amount} {isProcessed ? 'refunded' : isFailed ? 'refund failed' : 'refund processing'}
                                </span>
                                <span className="text-on-surface-variant block text-[11px]">
                                  {ref.reason || 'Partial / Full Refund'}
                                  {ref.refundMode === 'OFFLINE_MANUAL' ? (
                                    <>
                                      {` • Offline (${ref.manualPaymentMode || 'MANUAL'})`}
                                      {ref.manualReferenceId ? ` • Ref: ${ref.manualReferenceId}` : ''}
                                      {ref.recordedByName ? ` • By ${ref.recordedByName}` : ''}
                                    </>
                                  ) : (
                                    ref.razorpayRefundId ? ` • ${ref.razorpayRefundId}` : ''
                                  )}
                                </span>
                                {ref.failureReason && (
                                  <span className="text-error block text-[10px] mt-0.5">{ref.failureReason}</span>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                {ref.refundMode === 'OFFLINE_MANUAL' && ref.status === 'PENDING' && canManageOrdersAction && canRefundAction && (
                                  <button
                                    type="button"
                                    onClick={() => openOfflineRefundModal("settle", ref)}
                                    className="px-2.5 py-1 rounded bg-primary text-on-primary text-[10px] font-bold hover:opacity-90 active:scale-[0.97] transition-[opacity,transform] duration-150 ease-out cursor-pointer"
                                  >
                                    Mark Refund Paid
                                  </button>
                                )}
                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${badgeStyle}`}>
                                  {ref.status}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      </div>

      {/* Page Bottom Footer / Subtle Whitespace */}
      <div className="pt-8 pb-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-on-surface-variant/50 border-t border-outline-variant/10 mt-6">
        <p>Order #{order.orderNumber} · Virasat Club Operations Hub</p>
        <p>All timestamps in Indian Standard Time (IST)</p>
      </div>
      
      <div className="h-6"></div>
      {/* Product Cross-Confirmation Modal */}
      {inspectItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-surface-container-lowest w-full max-w-2xl rounded-2xl shadow-2xl border border-outline-variant/30 overflow-hidden flex flex-col max-h-[90vh]">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-outline-variant/20 bg-surface flex justify-between items-center">
              <div className="flex items-center gap-2">
                <span className="p-1.5 bg-primary/10 text-primary rounded-lg flex items-center justify-center">
                  <span className="material-symbols-outlined text-[20px]">fact_check</span>
                </span>
                <div>
                  <h3 className="font-headline-sm text-base font-bold text-on-surface">Product Cross-Confirmation</h3>
                  <p className="text-xs text-on-surface-variant font-mono">Verify ordered variant against live catalog &amp; warehouse inventory</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => { setInspectItem(null); setInspectProductData(null); }}
                className="p-1.5 text-on-surface-variant hover:text-on-surface rounded-lg hover:bg-surface-container cursor-pointer"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto space-y-6">
              {/* Top Summary Card */}
              <div className="flex flex-col sm:flex-row gap-5 p-4 rounded-xl bg-surface-container-low border border-outline-variant/30">
                <div className="w-24 h-32 bg-surface-container rounded-lg overflow-hidden relative shrink-0 border border-outline-variant/40">
                  {getItemVariantImage(inspectItem) ? (
                    <Image src={getItemVariantImage(inspectItem)} alt={inspectItem.productName} fill className="object-cover" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-outline">
                      <span className="material-symbols-outlined text-3xl">image</span>
                    </div>
                  )}
                </div>

                <div className="flex-1 min-w-0 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h4 className="font-headline-sm text-lg font-bold text-on-surface leading-snug">
                        {inspectItem.productName}
                      </h4>
                      {inspectProductData?.slug && (
                        <p className="text-xs text-on-surface-variant font-mono">Slug: /{inspectProductData.slug}</p>
                      )}
                    </div>
                    {inspectProductData?.status && (
                      <span className={`px-2.5 py-0.5 rounded-full font-mono text-[10px] font-bold uppercase ${
                        inspectProductData.status === "ACTIVE" ? "bg-emerald-100 text-emerald-800" : "bg-neutral-200 text-neutral-800"
                      }`}>
                        {inspectProductData.status}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-outline-variant/20 font-mono text-xs">
                    <div>
                      <span className="text-on-surface-variant text-[11px] block">ORDERED PRICE</span>
                      <strong className="text-on-surface text-sm">₹{Number(inspectItem.unitPrice || 0).toLocaleString()}</strong>
                    </div>
                    <div>
                      <span className="text-on-surface-variant text-[11px] block">QUANTITY</span>
                      <strong className="text-on-surface text-sm">{inspectItem.quantity} unit{inspectItem.quantity > 1 ? "s" : ""}</strong>
                    </div>
                    <div>
                      <span className="text-on-surface-variant text-[11px] block">LINE TOTAL</span>
                      <strong className="text-primary text-sm font-bold">₹{Number(inspectItem.lineTotal || (inspectItem.unitPrice * inspectItem.quantity) || 0).toLocaleString()}</strong>
                    </div>
                  </div>
                </div>
              </div>

              {/* Cross-Check Table: Ordered Variant vs In-Stock Catalog Variant */}
              <div className="border border-outline-variant/30 rounded-xl overflow-hidden bg-surface">
                <div className="p-3.5 bg-surface-bright border-b border-outline-variant/30 flex justify-between items-center">
                  <span className="font-mono text-xs font-bold uppercase text-on-surface flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[16px] text-primary">verified</span>
                    Variant Cross-Check
                  </span>
                  {inspectLoading && (
                    <span className="text-xs text-primary font-mono animate-pulse">Syncing live warehouse stock...</span>
                  )}
                </div>

                <div className="p-4 space-y-3 font-mono text-xs">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/20">
                      <span className="text-[10px] text-on-surface-variant uppercase font-bold block mb-1">CUSTOMER SELECTION</span>
                      <p className="text-sm font-bold text-on-surface">Size: <span className="text-primary">{inspectItem.selectedSize || "N/A"}</span></p>
                      <p className="text-sm font-bold text-on-surface mt-1">Color: <span className="text-primary">{inspectItem.selectedColor || "N/A"}</span></p>
                    </div>

                    <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/20">
                      <span className="text-[10px] text-on-surface-variant uppercase font-bold block mb-1">CATALOG STOCK STATUS</span>
                      {(() => {
                        const variants = inspectProductData?.variants || (typeof inspectItem.productId === "object" ? inspectItem.productId?.variants : []) || [];
                        const matched = variants.find((v: any) =>
                          (v.size || "").toUpperCase() === (inspectItem.selectedSize || "").toUpperCase() &&
                          (v.color || "").toLowerCase() === (inspectItem.selectedColor || "").toLowerCase()
                        );

                        if (!matched) {
                          return (
                            <p className="text-xs text-on-surface-variant italic mt-1">
                              Variant not explicitly tracked or custom specification.
                            </p>
                          );
                        }

                        const stock = Number(matched.stock || 0);
                        return (
                          <div>
                            <p className="text-xs font-bold text-on-surface">SKU: <span className="text-on-surface-variant">{matched.sku || "N/A"}</span></p>
                            <p className="text-xs font-bold mt-1">
                              Stock: <span className={stock > 10 ? "text-emerald-700" : stock > 0 ? "text-amber-700" : "text-red-700"}>
                                {stock} units available
                              </span>
                            </p>
                          </div>
                        );
                      })()}
                    </div>
                  </div>

                  {/* Garment Specifications if available */}
                  {(inspectProductData?.fabric || inspectProductData?.gsm || inspectProductData?.fit) && (
                    <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/20 grid grid-cols-3 gap-2 text-[11px]">
                      {inspectProductData.fabric && <div><span className="text-on-surface-variant block">FABRIC</span><strong>{inspectProductData.fabric}</strong></div>}
                      {inspectProductData.gsm && <div><span className="text-on-surface-variant block">WEIGHT</span><strong>{inspectProductData.gsm} GSM</strong></div>}
                      {inspectProductData.fit && <div><span className="text-on-surface-variant block">FIT</span><strong>{inspectProductData.fit}</strong></div>}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Modal Footer Actions */}
            <div className="px-6 py-4 border-t border-outline-variant/20 bg-surface flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                {(() => {
                  const pId = typeof inspectItem.productId === "object" ? inspectItem.productId?._id : inspectItem.productId;
                  const pSlug = inspectProductData?.slug || (typeof inspectItem.productId === "object" ? inspectItem.productId?.slug : "");

                  return (
                    <>
                      {pId && (
                        <Link
                          href={`/admin/products/${pId}/edit`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3.5 py-2 rounded-lg border border-outline-variant bg-surface-container-high text-on-surface font-label-caps text-xs font-bold hover:bg-surface-container-highest transition-colors flex items-center gap-1.5"
                        >
                          <span className="material-symbols-outlined text-[16px]">edit</span>
                          <span>Edit in Product Catalog</span>
                          <span className="material-symbols-outlined text-[14px]">open_in_new</span>
                        </Link>
                      )}
                      {pSlug && (
                        <Link
                          href={`/shop/${pSlug}${inspectItem.selectedColor ? `?color=${encodeURIComponent(inspectItem.selectedColor)}` : ""}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3.5 py-2 rounded-lg border border-outline-variant bg-surface-container-high text-on-surface font-label-caps text-xs font-bold hover:bg-surface-container-highest transition-colors flex items-center gap-1.5"
                        >
                          <span className="material-symbols-outlined text-[16px]">visibility</span>
                          <span>View on Storefront</span>
                          <span className="material-symbols-outlined text-[14px]">open_in_new</span>
                        </Link>
                      )}
                    </>
                  );
                })()}
              </div>

              <button
                type="button"
                onClick={() => { setInspectItem(null); setInspectProductData(null); }}
                className="px-5 py-2 bg-neutral-900 text-white font-label-caps text-xs font-bold rounded-lg hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Accessible Shipment Dispatch Dialog Modal */}
      {isShipmentModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="shipment-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
        >
          <div className="bg-surface-container-lowest w-full max-w-lg rounded-2xl shadow-2xl border border-outline-variant/30 overflow-hidden flex flex-col p-4 sm:p-6 space-y-4 sm:space-y-5 max-h-[92vh] overflow-y-auto">
            <div className="flex justify-between items-center border-b border-outline-variant/20 pb-3">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-primary text-[20px]">local_shipping</span>
                <h2 id="shipment-dialog-title" className="font-headline-sm text-base font-bold text-on-surface uppercase">
                  Manual Courier Dispatch (Offline)
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsShipmentModalOpen(false)}
                className="p-1 text-on-surface-variant hover:text-on-surface rounded"
                aria-label="Close shipment dialog"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            {shipmentModalError && (
              <div className="p-3 bg-red-50 text-red-600 border border-red-200 rounded-lg text-xs font-mono">
                {shipmentModalError}
              </div>
            )}

            <form onSubmit={handleDispatchShipment} className="space-y-4">
              <div className="p-3 bg-surface-container-low rounded-lg text-xs font-mono text-neutral-600 border border-outline-variant/30 space-y-1">
                <p className="font-bold text-on-surface">Offline / Manual Carrier Mode</p>
                <p className="text-[11px] text-neutral-500">
                  Use this modal to enter tracking numbers for offline or local couriers. For integrated multi-carrier dispatch (Delhivery, BlueDart, Shadowfax, etc.), use the NimbusPost rate comparison above.
                </p>
              </div>
              <div className="space-y-3 p-3 bg-surface-container-low/50 rounded-lg border border-outline-variant/30">
                <div className="space-y-1">
                  <label className="font-mono text-[11px] uppercase font-bold text-on-surface">
                    Carrier Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={manualCarrierInput}
                    onChange={(e) => setManualCarrierInput(e.target.value)}
                    placeholder="e.g. Delhivery, BlueDart, DTDC, Local Transport"
                    required
                    className="w-full px-3 py-2 text-xs bg-surface-container-lowest border border-outline-variant/50 rounded-lg font-mono focus:outline-none focus:border-primary text-on-surface"
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-mono text-[11px] uppercase font-bold text-on-surface">
                    Tracking / AWB Number <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={manualAwbInput}
                    onChange={(e) => setManualAwbInput(e.target.value)}
                    placeholder="e.g. 143289012345"
                    required
                    className="w-full px-3 py-2 text-xs bg-surface-container-lowest border border-outline-variant/50 rounded-lg font-mono focus:outline-none focus:border-primary text-on-surface"
                  />
                </div>
                <label className="flex items-start gap-2 pt-1 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={trackViaNimbusPost}
                    onChange={(e) => setTrackViaNimbusPost(e.target.checked)}
                    className="mt-0.5 rounded border-outline-variant text-primary focus:ring-primary cursor-pointer"
                  />
                  <span className="text-[11px] font-mono text-on-surface leading-snug">
                    Track live via NimbusPost{" "}
                    <span className="block text-[10px] text-on-surface-variant font-normal">
                      Enable if this AWB was booked on NimbusPost so live tracking &amp; status page updates work automatically.
                    </span>
                  </span>
                </label>
              </div>

              {/* Package Dimensions & Weight */}
              <div className="space-y-1.5">
                <label className="font-mono text-[11px] uppercase font-bold text-on-surface">
                  Package Specifications
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-2.5">
                  <div>
                    <span className="block text-[10px] font-mono text-neutral-400 mb-0.5">WEIGHT (g)</span>
                    <input
                      type="number"
                      min="1"
                      value={weightGramsInput}
                      onChange={(e) => setWeightGramsInput(e.target.value)}
                      required
                      className="w-full px-2 py-1.5 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg font-mono focus:outline-none focus:border-primary text-on-surface"
                    />
                  </div>
                  <div>
                    <span className="block text-[10px] font-mono text-neutral-400 mb-0.5">L (cm)</span>
                    <input
                      type="number"
                      min="1"
                      value={lengthCmInput}
                      onChange={(e) => setLengthCmInput(e.target.value)}
                      required
                      className="w-full px-2 py-1.5 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg font-mono focus:outline-none focus:border-primary text-on-surface"
                    />
                  </div>
                  <div>
                    <span className="block text-[10px] font-mono text-neutral-400 mb-0.5">W (cm)</span>
                    <input
                      type="number"
                      min="1"
                      value={widthCmInput}
                      onChange={(e) => setWidthCmInput(e.target.value)}
                      required
                      className="w-full px-2 py-1.5 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg font-mono focus:outline-none focus:border-primary text-on-surface"
                    />
                  </div>
                  <div>
                    <span className="block text-[10px] font-mono text-neutral-400 mb-0.5">H (cm)</span>
                    <input
                      type="number"
                      min="1"
                      value={heightCmInput}
                      onChange={(e) => setHeightCmInput(e.target.value)}
                      required
                      className="w-full px-2 py-1.5 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg font-mono focus:outline-none focus:border-primary text-on-surface"
                    />
                  </div>
                </div>
              </div>

              <div className="pt-3 border-t border-outline-variant/20 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsShipmentModalOpen(false)}
                  disabled={statusLoading}
                  className="px-4 py-2 font-mono text-xs uppercase font-bold text-neutral-600 hover:text-black rounded-lg transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                {canManageOrdersAction && (
                  <button
                    type="submit"
                    disabled={statusLoading}
                    className="px-5 py-2 bg-primary text-on-primary font-mono text-xs uppercase font-bold tracking-wider rounded-lg hover:bg-primary/90 transition-colors disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                  >
                    {statusLoading ? "Creating..." : "Confirm & Dispatch"}
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin Cancel Items Modal */}
      {isCancelItemsModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-surface-container-lowest w-full max-w-lg rounded-2xl shadow-2xl border border-outline-variant/30 overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-6 py-4 border-b border-outline-variant/20 bg-surface flex justify-between items-center">
              <div className="flex items-center gap-2">
                <span className="p-1.5 bg-error-container/20 text-error rounded-lg flex items-center justify-center">
                  <span className="material-symbols-outlined text-[20px]">remove_shopping_cart</span>
                </span>
                <div>
                  <h3 className="font-headline-sm text-base font-bold text-on-surface">Cancel Order Items</h3>
                  <p className="text-xs text-on-surface-variant font-mono">Order #{order.orderNumber}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsCancelItemsModalOpen(false)}
                className="p-1.5 text-on-surface-variant hover:text-on-surface rounded-lg hover:bg-surface-container cursor-pointer"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5">
              {cancelItemsError && (
                <div className="p-3 bg-red-50 text-red-700 border border-red-200 rounded-lg text-xs font-mono font-bold">
                  {cancelItemsError}
                </div>
              )}

              <p className="text-xs text-on-surface-variant leading-relaxed">
                Cancelling items restores inventory and calculates prorated refunds for paid orders. If all items become cancelled, the order is automatically marked CANCELLED.
              </p>

              <div className="space-y-3">
                <span className="block text-xs font-label-caps uppercase text-on-surface font-bold">
                  Select Items &amp; Quantity to Cancel
                </span>
                <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                  {order.items
                    .filter((it: any) => (it.quantity - (it.cancelledQuantity || 0)) > 0)
                    .map((item: any) => {
                      const remaining = item.quantity - (itCancelledQty(item) || 0);
                      const selectedQty = adminCancelItemsMap[item._id] || 0;
                      const isSelected = selectedQty > 0;
                      const discountRatio = order.subtotal > 0 ? ((order.discount || 0) / order.subtotal) : 0;
                      const unitPrice = (item.lineTotal / (item.quantity || 1)) * (1 - discountRatio);
                      const lineRefund = Math.round(selectedQty * unitPrice);

                      function itCancelledQty(it: any) {
                        return it.cancelledQuantity || 0;
                      }

                      return (
                        <div
                          key={item._id}
                          className={`p-3 rounded-xl border transition-colors flex items-center justify-between gap-3 ${
                            isSelected
                              ? "bg-red-50/50 border-red-200"
                              : "bg-surface-container-low/50 border-outline-variant/20"
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={(e) => {
                                setAdminCancelItemsMap((prev) => ({
                                  ...prev,
                                  [item._id]: e.target.checked ? remaining : 0,
                                }));
                              }}
                              className="w-4 h-4 rounded text-error focus:ring-error cursor-pointer"
                            />
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-on-surface truncate">{item.productName}</p>
                              <p className="text-[11px] text-on-surface-variant font-mono">
                                {item.selectedSize} / {item.selectedColor} · Max active: {remaining}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-3 shrink-0">
                            {isSelected && (
                              <select
                                value={selectedQty}
                                onChange={(e) => {
                                  const val = parseInt(e.target.value, 10);
                                  setAdminCancelItemsMap((prev) => ({
                                    ...prev,
                                    [item._id]: val,
                                  }));
                                }}
                                className="text-xs font-mono font-bold bg-surface-bright border border-outline-variant/50 rounded-lg p-1 text-on-surface"
                              >
                                {Array.from({ length: remaining }, (_, i) => i + 1).map((n) => (
                                  <option key={n} value={n}>
                                    Qty: {n}
                                  </option>
                                ))}
                              </select>
                            )}
                            <span className="text-xs font-bold font-mono text-on-surface min-w-[55px] text-right">
                              {isSelected ? `₹${lineRefund}` : `₹${item.unitPrice}`}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>

              {order.paymentStatus === 'PAID' && (
                <div className="p-3 bg-green-50 border border-green-200 rounded-xl text-xs flex justify-between items-center text-green-900">
                  <span className="font-medium">Estimated Prorated Refund:</span>
                  <span className="font-bold text-sm font-mono">
                    ₹{(() => {
                      const discountRatio = order.subtotal > 0 ? ((order.discount || 0) / order.subtotal) : 0;
                      let est = 0;
                      for (const item of order.items) {
                        const q = adminCancelItemsMap[item._id] || 0;
                        if (q > 0) {
                          const unitPrice = (item.lineTotal / (item.quantity || 1)) * (1 - discountRatio);
                          est += Math.round(q * unitPrice);
                        }
                      }
                      return est.toLocaleString();
                    })()}
                  </span>
                </div>
              )}

              <div>
                <label className="block text-xs font-mono font-bold text-on-surface-variant uppercase tracking-wider mb-1">
                  Cancellation Reason / Note
                </label>
                <input
                  type="text"
                  value={adminCancelReason}
                  onChange={(e) => setAdminCancelReason(e.target.value)}
                  placeholder="e.g. Customer requested via phone, out of stock, etc."
                  className="w-full px-3 py-2 bg-surface-container-low border border-outline-variant/50 rounded-lg text-xs font-mono text-on-surface focus:outline-none focus:border-primary"
                />
              </div>

              {isOfflinePaidOrder && (
                <div className="p-3.5 rounded-xl border border-outline-variant/40 bg-surface-container-low/60 space-y-3 text-xs">
                  <div>
                    <label className="block font-mono text-[10px] uppercase font-bold text-on-surface-variant mb-1.5">
                      Offline Refund Status — Has the refund been paid? *
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setOfflineRefundAlreadyPaid(false)}
                        className={`px-3 py-2 rounded-lg border text-left transition-[background-color,border-color,transform] duration-150 ease-out active:scale-[0.97] cursor-pointer ${
                          !offlineRefundAlreadyPaid
                            ? "border-amber-500 bg-amber-500/10 text-amber-800 dark:text-amber-300 font-bold"
                            : "border-outline-variant bg-surface text-on-surface-variant"
                        }`}
                      >
                        <div className="text-xs">No, Pending Payout</div>
                        <div className="text-[10px] opacity-80">Mark Paid later</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setOfflineRefundAlreadyPaid(true)}
                        className={`px-3 py-2 rounded-lg border text-left transition-[background-color,border-color,transform] duration-150 ease-out active:scale-[0.97] cursor-pointer ${
                          offlineRefundAlreadyPaid
                            ? "border-primary bg-primary/10 text-primary font-bold"
                            : "border-outline-variant bg-surface text-on-surface-variant"
                        }`}
                      >
                        <div className="text-xs">Yes, Already Paid</div>
                        <div className="text-[10px] opacity-80">Enter mode &amp; UTR</div>
                      </button>
                    </div>
                  </div>

                  {offlineRefundAlreadyPaid && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">
                          Refund Mode *
                        </label>
                        <select
                          value={offlineRefundMode}
                          onChange={(e) => setOfflineRefundMode(e.target.value as "UPI" | "BANK_TRANSFER" | "CASH")}
                          className="w-full px-2.5 py-2 rounded-lg border border-outline-variant bg-surface text-on-surface font-mono"
                        >
                          <option value="UPI">UPI</option>
                          <option value="BANK_TRANSFER">Bank Transfer (NEFT/IMPS)</option>
                          <option value="CASH">Cash</option>
                        </select>
                      </div>
                      <div>
                        <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">
                          {offlineRefundMode === "CASH" ? "Receipt / Ref ID *" : "Refund UTR / Ref ID *"}
                        </label>
                        <input
                          type="text"
                          value={offlineRefundRef}
                          onChange={(e) => setOfflineRefundRef(e.target.value)}
                          placeholder={offlineRefundMode === "CASH" ? "CASH-REF-01" : "Refund UTR / Ref"}
                          className="w-full px-2.5 py-2 rounded-lg border border-outline-variant bg-surface text-on-surface font-mono"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-outline-variant/20 bg-surface flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setIsCancelItemsModalOpen(false)}
                disabled={cancelItemsLoading}
                className="px-4 py-2 font-mono text-xs uppercase font-bold text-neutral-600 hover:text-black rounded-lg transition-colors cursor-pointer"
              >
                Close
              </button>
              {canManageOrdersAction && canRefundAction && (
                <button
                  type="button"
                  onClick={handleAdminCancelItems}
                  disabled={cancelItemsLoading}
                  className="px-5 py-2 bg-error-container/20 text-error border border-error/30 hover:bg-error-container/30 font-mono text-xs uppercase font-bold tracking-wider rounded-lg transition-colors disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                >
                  {cancelItemsLoading ? (
                    <>
                      <span className="material-symbols-outlined text-[16px] animate-spin">sync</span>
                      <span>Cancelling Items...</span>
                    </>
                  ) : (
                    <span>Confirm Item Cancellation</span>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Admin Initiate Return Modal */}
      {isInitiateReturnOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="initiate-return-modal-title"
        >
          <div className="bg-surface-container-lowest border border-outline-variant/40 rounded-xl shadow-2xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-outline-variant/30 flex items-center justify-between bg-surface">
              <div>
                <h2 id="initiate-return-modal-title" className="font-headline-sm text-base font-bold text-on-surface">
                  Initiate Return on Behalf of Customer
                </h2>
                <p className="text-[11px] font-mono text-on-surface-variant mt-0.5">
                  Creates an approved return so you can immediately book Reverse QC pickup.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsInitiateReturnOpen(false)}
                className="p-1.5 text-on-surface-variant hover:text-on-surface rounded-lg cursor-pointer"
                aria-label="Close modal"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            <form onSubmit={handleSubmitInitiateReturn} className="p-5 overflow-y-auto space-y-4">
              <div className="space-y-2.5">
                {(order.items || []).map((it: any) => {
                  const vId = String(it.variantId);
                  const maxQty = Math.max(0, (it.quantity || 0) - (it.cancelledQuantity || 0));
                  if (maxQty <= 0) return null;
                  const qty = returnItemQtyMap[vId] ?? 0;
                  return (
                    <div key={vId} className="p-3 rounded-lg border border-outline-variant/40 bg-surface-container-low/40 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-on-surface truncate">{it.productName}</p>
                          <p className="text-[11px] font-mono text-on-surface-variant">
                            {it.selectedColor || "Default"} · {it.selectedSize || "Std"} · Max {maxQty}
                          </p>
                        </div>
                        <input
                          type="number"
                          min={0}
                          max={maxQty}
                          value={qty}
                          onChange={(e) =>
                            setReturnItemQtyMap((prev) => ({
                              ...prev,
                              [vId]: Math.max(0, Math.min(maxQty, Number(e.target.value) || 0)),
                            }))
                          }
                          className="w-16 px-2 py-1 text-xs font-mono font-bold text-center bg-surface border border-outline-variant rounded"
                        />
                      </div>
                      {qty > 0 && (
                        <select
                          value={returnItemReasonMap[vId] || "WRONG_SIZE"}
                          onChange={(e) =>
                            setReturnItemReasonMap((prev) => ({ ...prev, [vId]: e.target.value }))
                          }
                          className="w-full px-2.5 py-1.5 text-xs font-mono bg-surface border border-outline-variant rounded"
                        >
                          <option value="WRONG_SIZE">Size / Fit Issue</option>
                          <option value="DAMAGED">Damaged / Defective</option>
                          <option value="WRONG_PRODUCT">Wrong Product Delivered</option>
                          <option value="QUALITY_ISSUE">Quality Issue</option>
                          <option value="CHANGED_MIND">Customer Changed Mind</option>
                          <option value="OTHER">Other</option>
                        </select>
                      )}
                    </div>
                  );
                })}
              </div>

              <div>
                <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">
                  Admin Note (Optional)
                </label>
                <input
                  type="text"
                  value={returnAdminNote}
                  onChange={(e) => setReturnAdminNote(e.target.value)}
                  placeholder="e.g. Customer requested return on WhatsApp"
                  className="w-full px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg"
                />
              </div>

              <div className="pt-2 border-t border-outline-variant/20 flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsInitiateReturnOpen(false)}
                  disabled={initiatingReturn}
                  className="px-4 py-2 rounded-lg border border-outline-variant text-xs font-bold text-on-surface hover:bg-surface-container-low cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={initiatingReturn}
                  className="px-5 py-2 rounded-lg bg-primary text-on-primary text-xs font-bold hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {initiatingReturn ? "Creating Return..." : "Create & Approve Return"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Offline / Manual Refund Prompt & Settlement Modal */}
      {offlineRefundModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-surface-container-lowest w-full max-w-md rounded-2xl border border-outline-variant/30 shadow-2xl overflow-hidden">
            <div className="p-4 border-b border-outline-variant/20 bg-surface-bright flex items-center justify-between">
              <div>
                <h3 className="font-headline-sm text-[16px] text-on-surface">
                  {offlineRefundModal.action === "settle"
                    ? "Mark Offline Refund as Paid"
                    : offlineRefundModal.action === "cancel"
                    ? "Cancel Order & Offline Refund"
                    : "Issue Offline Refund"}
                </h3>
                <p className="text-[11px] text-on-surface-variant">
                  Order #{order.orderNumber} · Offline Payment ({payment?.manualPaymentMode || payment?.provider})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOfflineRefundModal(null)}
                disabled={offlineRefundSubmitting}
                className="p-1.5 rounded-lg hover:bg-surface-container text-on-surface-variant cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            <form onSubmit={handleSubmitOfflineRefundModal} className="p-5 space-y-3.5 text-xs">
              {offlineRefundError && (
                <div className="p-2.5 rounded-lg bg-error/10 border border-error/30 text-error text-[11px] font-medium">
                  {offlineRefundError}
                </div>
              )}

              {offlineRefundModal.action === "issue" && (
                <div>
                  <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">
                    Refund Amount (₹) *
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={order.total}
                    step="0.01"
                    required
                    value={offlineRefundAmount}
                    onChange={(e) => setOfflineRefundAmount(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-outline-variant bg-surface text-on-surface font-mono"
                  />
                </div>
              )}

              {offlineRefundModal.action !== "settle" && (
                <div>
                  <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">
                    {offlineRefundModal.action === "cancel" ? "Cancellation Reason *" : "Refund Reason *"}
                  </label>
                  <input
                    type="text"
                    required
                    value={offlineRefundReason}
                    onChange={(e) => setOfflineRefundReason(e.target.value)}
                    placeholder={offlineRefundModal.action === "cancel" ? "Cancelled by admin" : "Partial Return / Customer Compensation"}
                    className="w-full px-3 py-2 rounded-lg border border-outline-variant bg-surface text-on-surface"
                  />
                </div>
              )}

              {offlineRefundModal.action !== "settle" && (
                <div>
                  <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1.5">
                    Has the refund been paid to the customer? *
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setOfflineRefundAlreadyPaid(true)}
                      className={`px-3 py-2 rounded-lg border text-left transition-[background-color,border-color,transform] duration-150 ease-out active:scale-[0.97] cursor-pointer ${
                        offlineRefundAlreadyPaid
                          ? "border-primary bg-primary/10 text-primary font-bold"
                          : "border-outline-variant bg-surface text-on-surface-variant"
                      }`}
                    >
                      <div className="text-xs">Yes, Already Paid</div>
                      <div className="text-[10px] opacity-80">Enter mode &amp; UTR</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOfflineRefundAlreadyPaid(false)}
                      className={`px-3 py-2 rounded-lg border text-left transition-[background-color,border-color,transform] duration-150 ease-out active:scale-[0.97] cursor-pointer ${
                        !offlineRefundAlreadyPaid
                          ? "border-amber-500 bg-amber-500/10 text-amber-800 dark:text-amber-300 font-bold"
                          : "border-outline-variant bg-surface text-on-surface-variant"
                      }`}
                    >
                      <div className="text-xs">No, Pending Payout</div>
                      <div className="text-[10px] opacity-80">Will pay later</div>
                    </button>
                  </div>
                </div>
              )}

              {(offlineRefundModal.action === "settle" || offlineRefundAlreadyPaid) && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">
                        Refund Mode *
                      </label>
                      <select
                        value={offlineRefundMode}
                        onChange={(e) => setOfflineRefundMode(e.target.value as "UPI" | "BANK_TRANSFER" | "CASH")}
                        className="w-full px-3 py-2 rounded-lg border border-outline-variant bg-surface text-on-surface font-mono"
                      >
                        <option value="UPI">UPI</option>
                        <option value="BANK_TRANSFER">Bank Transfer (NEFT/IMPS)</option>
                        <option value="CASH">Cash</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">
                        {offlineRefundMode === "CASH" ? "Receipt / Ref ID *" : "Refund UTR / Ref ID *"}
                      </label>
                      <input
                        type="text"
                        required
                        minLength={offlineRefundMode === "CASH" ? 4 : 6}
                        value={offlineRefundRef}
                        onChange={(e) => setOfflineRefundRef(e.target.value)}
                        placeholder={offlineRefundMode === "CASH" ? "CASH-REF-01" : "Refund UTR / Ref"}
                        className="w-full px-3 py-2 rounded-lg border border-outline-variant bg-surface text-on-surface font-mono"
                      />
                    </div>
                  </div>
                </>
              )}

              <div>
                <label className="block font-mono text-[10px] uppercase text-on-surface-variant mb-1">
                  Notes (Optional)
                </label>
                <input
                  type="text"
                  value={offlineRefundNotes}
                  onChange={(e) => setOfflineRefundNotes(e.target.value)}
                  placeholder="e.g. Refunded to customer GPay"
                  className="w-full px-3 py-2 rounded-lg border border-outline-variant bg-surface text-on-surface"
                />
              </div>

              <div className="pt-2 border-t border-outline-variant/20 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setOfflineRefundModal(null)}
                  disabled={offlineRefundSubmitting}
                  className="px-4 py-2 rounded-lg border border-outline-variant text-xs font-bold text-on-surface hover:bg-surface-container-low active:scale-[0.97] transition-[background-color,transform] duration-150 ease-out cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={offlineRefundSubmitting}
                  className="px-5 py-2 rounded-lg bg-primary text-on-primary text-xs font-bold hover:opacity-90 active:scale-[0.97] transition-[opacity,transform] duration-150 ease-out disabled:opacity-50 cursor-pointer"
                >
                  {offlineRefundSubmitting
                    ? "Saving..."
                    : offlineRefundModal.action === "settle"
                    ? "Confirm Refund Paid"
                    : offlineRefundModal.action === "cancel"
                    ? "Cancel Order"
                    : offlineRefundAlreadyPaid
                    ? "Record Refund Paid"
                    : "Record Pending Refund"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
