export interface ArchivableOrderCandidate {
  status?: string | null;
  paymentStatus?: string | null;
  isArchived?: boolean | null;
}

const ACTIVE_OR_FULFILLED_STATUSES = new Set([
  'CONFIRMED',
  'PROCESSING',
  'SHIPPED',
  'DELIVERED',
]);

/**
 * Returns true if an order is eligible to be moved to the Admin Archived view.
 * Only failed-payment, expired, or unpaid cancelled orders may be archived;
 * paid, refunded, or active fulfillment orders are never archivable.
 */
export function isOrderArchivable(
  order: ArchivableOrderCandidate | null | undefined
): boolean {
  if (!order || order.isArchived) return false;

  const status = (order.status ?? '').toUpperCase();
  const paymentStatus = (order.paymentStatus ?? '').toUpperCase();

  if (paymentStatus === 'PAID' || paymentStatus === 'REFUNDED') {
    return false;
  }
  if (ACTIVE_OR_FULFILLED_STATUSES.has(status)) {
    return false;
  }

  return (
    paymentStatus === 'FAILED' ||
    status === 'EXPIRED' ||
    status === 'CANCELLED'
  );
}
