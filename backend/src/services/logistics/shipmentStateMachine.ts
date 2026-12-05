import { FulfillmentStatus, IFulfillment } from '../../models/Fulfillment';
import { IOrder } from '../../models/Order';
import { AppError } from '../../utils/AppError';

export const SHIPMENT_STATUS_RANK: Record<string, number> = {
  PENDING: 0,
  LABEL_CREATED: 1,
  PICKUP_REQUESTED: 2,
  PICKED_UP: 3,
  SHIPPED: 4,
  IN_TRANSIT: 5,
  OUT_FOR_DELIVERY: 6,
  DELIVERED: 7,
};

export const TERMINAL_SHIPMENT_STATUSES: ReadonlySet<string> = new Set([
  'DELIVERED',
  'CANCELLED',
  'RTO',
]);

export const TERMINAL_ORDER_STATUSES: ReadonlySet<string> = new Set([
  'DELIVERED',
  'CANCELLED',
  'EXPIRED',
]);

export const DELIVERABLE_ORDER_STATUSES: ReadonlySet<string> = new Set([
  'CONFIRMED',
  'PROCESSING',
  'SHIPPED',
]);

/**
 * Shared PAID + QC PASSED readiness check used by both markReadyToShip and createShipment.
 */
export function assertPaidAndQcPassedForReadyToShip(
  order: Pick<IOrder, 'paymentStatus'>,
  fulfillment: Pick<IFulfillment, 'qc'>
): void {
  if (order.paymentStatus !== 'PAID') {
    throw new AppError(
      'Order payment must be PAID before marking Ready to Ship or creating a shipment',
      400,
      'ORDER_UNPAID'
    );
  }

  if (fulfillment.qc?.status !== 'PASSED') {
    throw new AppError(
      'Order must pass Quality Check (QC) before marking Ready to Ship',
      400,
      'QC_NOT_PASSED'
    );
  }
}

/**
 * Enforces that an order is PAID and its fulfillment is READY_TO_SHIP (with QC PASSED)
 * before a shipment can be created.
 */
export function assertReadyForShipment(
  order: Pick<IOrder, 'paymentStatus'>,
  fulfillment: Pick<IFulfillment, 'status' | 'qc'> | null | undefined
): void {
  if (order.paymentStatus !== 'PAID') {
    throw new AppError(
      `Unpaid order cannot be shipped. Order payment status must be PAID (current: ${order.paymentStatus}).`,
      400,
      'ORDER_UNPAID'
    );
  }

  if (!fulfillment) {
    throw new AppError(
      'No fulfillment record found for this order. Order must be READY_TO_SHIP before creating a shipment.',
      400,
      'FULFILLMENT_NOT_FOUND'
    );
  }

  if (fulfillment.status !== FulfillmentStatus.READY_TO_SHIP) {
    throw new AppError(
      `Order is not ready for shipment. Fulfillment status must be READY_TO_SHIP (current: ${fulfillment.status}).`,
      400,
      'FULFILLMENT_NOT_READY_TO_SHIP'
    );
  }

  assertPaidAndQcPassedForReadyToShip(order, fulfillment);
}

export interface TransitionEvaluation {
  shouldUpdate: boolean;
  reason?: string;
}

/**
 * Evaluates whether a shipment status transition is valid under rank, terminal-state,
 * and order-state/payment invariants. Shared by logistics webhooks and tracking refresh.
 */
export function evaluateShipmentTransition(
  currentShipmentStatus: string,
  targetShipmentStatus: string | null | undefined,
  order: Pick<IOrder, 'status' | 'paymentStatus' | 'orderNumber'> | null | undefined
): TransitionEvaluation {
  if (!targetShipmentStatus) {
    return { shouldUpdate: false, reason: 'No target shipment status' };
  }

  if (TERMINAL_SHIPMENT_STATUSES.has(currentShipmentStatus)) {
    if (targetShipmentStatus === currentShipmentStatus) {
      return {
        shouldUpdate: false,
        reason: `Idempotent replay of terminal shipment status ${currentShipmentStatus}`,
      };
    }
    return {
      shouldUpdate: false,
      reason: `Shipment is in terminal state ${currentShipmentStatus}; ignoring transition to ${targetShipmentStatus}`,
    };
  }

  if (targetShipmentStatus === 'DELIVERED') {
    if (!order) {
      return { shouldUpdate: false, reason: 'Order not found for DELIVERED transition' };
    }
    if (order.paymentStatus !== 'PAID') {
      return {
        shouldUpdate: false,
        reason: `Order ${order.orderNumber} is not PAID (${order.paymentStatus})`,
      };
    }
    if (!DELIVERABLE_ORDER_STATUSES.has(order.status)) {
      return {
        shouldUpdate: false,
        reason: `Order ${order.orderNumber} is in ${order.status} state; cannot transition to DELIVERED`,
      };
    }
  }

  if (order && TERMINAL_ORDER_STATUSES.has(order.status)) {
    if (targetShipmentStatus !== 'CANCELLED' && targetShipmentStatus !== 'RTO') {
      return {
        shouldUpdate: false,
        reason: `Order ${order.orderNumber} is in terminal state ${order.status}; ignoring transition to ${targetShipmentStatus}`,
      };
    }
  }

  if (
    targetShipmentStatus in SHIPMENT_STATUS_RANK &&
    currentShipmentStatus in SHIPMENT_STATUS_RANK &&
    SHIPMENT_STATUS_RANK[targetShipmentStatus] < SHIPMENT_STATUS_RANK[currentShipmentStatus]
  ) {
    return {
      shouldUpdate: false,
      reason: `Out-of-order regression from ${currentShipmentStatus} to ${targetShipmentStatus}`,
    };
  }

  if (targetShipmentStatus === currentShipmentStatus) {
    return { shouldUpdate: false, reason: 'Shipment status unchanged' };
  }

  return { shouldUpdate: true };
}
