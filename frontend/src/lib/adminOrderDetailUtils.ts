export interface AdminTimelineStage {
  id: 'placed' | 'payment' | 'confirmed' | 'shipped' | 'delivered';
  label: string;
  date: string | null;
  status: 'complete' | 'pending' | 'failed';
}

export function buildAdminOrderTimelineStages(params: {
  order: any;
  payment?: any;
  shipment?: any;
  fulfillment?: any;
  refunds?: any[];
}): AdminTimelineStage[] {
  const { order, payment, shipment, fulfillment, refunds = [] } = params;
  const isPaid =
    order.paymentStatus === 'PAID' ||
    order.paymentStatus === 'REFUNDED' ||
    payment?.status === 'CAPTURED' ||
    payment?.status === 'REFUNDED' ||
    refunds.some((r) => r.status === 'PROCESSED');
  const isConfirmed = ['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'].includes(order.status);
  const isShipped = ['SHIPPED', 'DELIVERED'].includes(order.status);
  const isDelivered = order.status === 'DELIVERED';
  const isCancelled = order.status === 'CANCELLED';

  const stages: AdminTimelineStage[] = [
    {
      id: 'placed',
      label: 'Order Placed',
      date: order.createdAt || null,
      status: 'complete',
    },
    {
      id: 'payment',
      label: 'Payment Received',
      date: isPaid
        ? payment?.capturedAt || payment?.createdAt || order.createdAt || null
        : null,
      status: isPaid ? 'complete' : isCancelled ? 'failed' : 'pending',
    },
    {
      id: 'confirmed',
      label: 'Order Confirmed',
      date: isConfirmed
        ? order.confirmedAt ||
          fulfillment?.pickedAt ||
          payment?.capturedAt ||
          payment?.createdAt ||
          order.createdAt ||
          null
        : null,
      status: isConfirmed ? 'complete' : isCancelled ? 'failed' : 'pending',
    },
    {
      id: 'shipped',
      label: 'Order Shipped',
      date: isShipped
        ? shipment?.shippedAt ||
          fulfillment?.handedOverAt ||
          fulfillment?.readyToShipAt ||
          shipment?.createdAt ||
          null
        : null,
      status: isShipped ? 'complete' : isCancelled ? 'failed' : 'pending',
    },
    {
      id: 'delivered',
      label: 'Order Delivered',
      date: isDelivered
        ? shipment?.deliveredAt || order.deliveredAt || order.updatedAt || null
        : null,
      status: isDelivered ? 'complete' : isCancelled ? 'failed' : 'pending',
    },
  ];

  // Enforce monotonic timestamps for completed stages (earlier stage <= later stage)
  let nextCapMs: number | null = null;
  for (let i = stages.length - 1; i >= 0; i--) {
    const st = stages[i];
    if (st.status !== 'complete' || !st.date) continue;
    const ms = new Date(st.date).getTime();
    if (Number.isNaN(ms)) continue;
    if (nextCapMs !== null && ms > nextCapMs) {
      st.date = new Date(nextCapMs).toISOString();
    } else {
      nextCapMs = ms;
    }
  }

  return stages;
}

export function shouldShowInitiateReturn(params: {
  order: any;
  returns?: any[];
  canManageReturnsAction: boolean;
}): boolean {
  const { order, returns = [], canManageReturnsAction } = params;
  if (!canManageReturnsAction) return false;
  if (order.status !== 'DELIVERED') return false;
  if (order.paymentStatus === 'REFUNDED') return false;

  const activeOrCompletedReturns = returns.filter(
    (r) => !['REJECTED', 'REJECTED_AFTER_INSPECTION', 'CANCELLED'].includes(r.status)
  );
  if (activeOrCompletedReturns.length === 0) return true;

  // If total returned quantity across non-rejected returns covers all delivered items, hide action
  const orderItems: any[] = Array.isArray(order.items) ? order.items : [];
  const totalReturnableQty = orderItems.reduce(
    (sum, item) => sum + Math.max(0, (item.quantity || 0) - (item.cancelledQuantity || 0)),
    0
  );
  if (totalReturnableQty === 0) return false;

  const returnedQty = activeOrCompletedReturns.reduce((sum, ret) => {
    const items: any[] = Array.isArray(ret.items) ? ret.items : [];
    return sum + items.reduce((s, it) => s + Math.max(0, it.quantity || 0), 0);
  }, 0);

  if (returnedQty >= totalReturnableQty) return false;
  if (activeOrCompletedReturns.some((r) => r.refundStatus === 'PROCESSED' && returnedQty === 0)) {
    return false;
  }
  return true;
}

export function getAdminOrderFinancialDisplay(order: any): {
  subtotal: number;
  discount: number;
  shipping: number;
  total: number;
} {
  const useInitial =
    order.status === 'CANCELLED' ||
    (typeof order.initialTotal === 'number' && order.initialTotal > 0 && Number(order.total || 0) === 0);

  if (useInitial) {
    return {
      subtotal: Number(order.initialSubtotal ?? order.subtotal ?? 0),
      discount: Number(order.initialDiscount ?? order.discount ?? 0),
      shipping: Number(order.initialShipping ?? order.shipping ?? 0),
      total: Number(order.initialTotal ?? order.total ?? 0),
    };
  }

  return {
    subtotal: Number(order.subtotal ?? 0),
    discount: Number(order.discount ?? 0),
    shipping: Number(order.shipping ?? 0),
    total: Number(order.total ?? 0),
  };
}

export function getWarehouseCompletionLabel(params: {
  fulfillmentStatus: string;
  orderStatus: string;
}): string {
  const { fulfillmentStatus, orderStatus } = params;
  if (orderStatus === 'DELIVERED') {
    return 'Fulfillment Complete (Delivered)';
  }
  if (fulfillmentStatus === 'HANDED_OVER') {
    return 'Fulfillment Complete (Handed Over)';
  }
  if (fulfillmentStatus === 'READY_TO_SHIP') {
    return 'Ready for Courier Handover';
  }
  return `Fulfillment Complete (${fulfillmentStatus})`;
}

/**
 * Payment verification / manual-paid actions are only valid while payment is
 * unsettled and the order has not been cancelled or expired.
 */
export function shouldShowOrderPaymentActions(order: {
  paymentStatus?: string;
  status?: string;
}): boolean {
  const pay = String(order?.paymentStatus || '').toUpperCase();
  const st = String(order?.status || '').toUpperCase();
  if (pay === 'PAID' || pay === 'REFUNDED') return false;
  if (st === 'CANCELLED' || st === 'EXPIRED') return false;
  return true;
}

/**
 * Warehouse fulfillment / packing slip / ship actions must not appear on
 * cancelled, expired, or refunded orders.
 */
export function shouldShowWarehouseShipActions(order: {
  paymentStatus?: string;
  status?: string;
}): boolean {
  const pay = String(order?.paymentStatus || '').toUpperCase();
  const st = String(order?.status || '').toUpperCase();
  if (st === 'CANCELLED' || st === 'EXPIRED') return false;
  if (pay === 'REFUNDED') return false;
  return true;
}
