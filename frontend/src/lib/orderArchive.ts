export interface ArchivableOrderLike {
  status?: string | null;
  paymentStatus?: string | null;
  isArchived?: boolean | null;
}

const ACTIVE_OR_FULFILLED_STATUSES = new Set([
  "CONFIRMED",
  "PROCESSING",
  "SHIPPED",
  "DELIVERED",
]);

/**
 * Returns true if an order can be archived from the Admin Orders list.
 * Matches backend `isOrderArchivable` rules: only failed-payment, expired,
 * or unpaid cancelled orders may be archived.
 */
export function isOrderArchivable(
  order: ArchivableOrderLike | null | undefined
): boolean {
  if (!order || order.isArchived) return false;

  const status = (order.status ?? "").toUpperCase();
  const paymentStatus = (order.paymentStatus ?? "").toUpperCase();

  if (paymentStatus === "PAID" || paymentStatus === "REFUNDED") {
    return false;
  }
  if (ACTIVE_OR_FULFILLED_STATUSES.has(status)) {
    return false;
  }

  return (
    paymentStatus === "FAILED" ||
    status === "EXPIRED" ||
    status === "CANCELLED"
  );
}
