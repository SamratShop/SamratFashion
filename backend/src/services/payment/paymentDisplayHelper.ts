export interface CanonicalPaymentDisplay {
  provider: string;
  method: string;
  status: string;
}

export function resolveCanonicalPaymentDisplay(params: {
  payment?: any;
  invoiceSnapshot?: any;
  order?: any;
  refundedAmount?: number;
}): CanonicalPaymentDisplay {
  const { payment, invoiceSnapshot, order, refundedAmount = 0 } = params;

  const isOfflineCash = Boolean(
    payment?.isOffline ||
      payment?.manualPaymentMode ||
      payment?.provider === 'CASH' ||
      invoiceSnapshot?.method === 'OFFLINE_CASH' ||
      invoiceSnapshot?.method === 'CASH' ||
      order?.paymentMethod === 'CASH'
  );

  let provider = 'UNKNOWN';
  let method = 'METHOD_NOT_RECORDED';

  if (isOfflineCash) {
    provider = payment?.provider || invoiceSnapshot?.provider || 'OFFLINE';
    const rawMode = String(
      payment?.manualPaymentMode ||
        (order?.paymentMethod === 'CASH' ? 'CASH' : '') ||
        invoiceSnapshot?.method ||
        'CASH'
    ).toUpperCase();
    method = rawMode === 'OFFLINE_CASH' ? 'CASH' : rawMode;
  } else if (
    payment?.provider === 'RAZORPAY' ||
    payment?.provider === 'RAZORPAY_MANUAL' ||
    payment?.razorpayPaymentId ||
    order?.paymentMethod === 'RAZORPAY' ||
    invoiceSnapshot?.provider === 'RAZORPAY'
  ) {
    provider = payment?.provider || 'RAZORPAY';
    method =
      invoiceSnapshot?.method && invoiceSnapshot.method !== 'METHOD_NOT_RECORDED'
        ? invoiceSnapshot.method
        : 'ONLINE_PREPAID';
  } else if (
    payment?.provider === 'COD' ||
    order?.paymentMethod === 'COD' ||
    invoiceSnapshot?.provider === 'COD' ||
    invoiceSnapshot?.method === 'CASH_ON_DELIVERY'
  ) {
    provider = 'COD';
    method = 'CASH_ON_DELIVERY';
  } else {
    provider = payment?.provider || invoiceSnapshot?.provider || 'UNKNOWN';
    method = invoiceSnapshot?.method || 'METHOD_NOT_RECORDED';
  }

  const totalAmount = Number(payment?.amount ?? order?.total ?? invoiceSnapshot?.amount ?? 0);
  const settledRefund = Number(payment?.refundedAmount ?? refundedAmount ?? 0);

  let status: string;
  if (
    order?.paymentStatus === 'REFUNDED' ||
    payment?.status === 'REFUNDED' ||
    (totalAmount > 0 && settledRefund >= totalAmount - 0.01)
  ) {
    status = 'REFUNDED';
  } else if (settledRefund > 0) {
    status = 'PARTIALLY_REFUNDED';
  } else if (order?.paymentStatus) {
    status = order.paymentStatus;
  } else if (payment?.status === 'CAPTURED') {
    status = 'PAID';
  } else {
    status = payment?.status || invoiceSnapshot?.status || 'UNKNOWN';
  }

  return { provider, method, status };
}

/**
 * Derives the display status of an invoice from actual processed refunds
 * (getRefundedAmountsByInvoice), never trusting a stale stored REFUNDED status
 * when no refund has actually processed.
 */
export function deriveInvoiceDisplayStatus(params: {
  storedStatus?: string;
  invoiceTotal?: number;
  refundedAmount?: number;
}): 'ISSUED' | 'VOID' | 'REFUNDED' {
  const { storedStatus, invoiceTotal = 0, refundedAmount = 0 } = params;
  if (storedStatus === 'VOID') return 'VOID';
  const settled = Number(refundedAmount) || 0;
  if (settled > 0 && (invoiceTotal <= 0 || settled >= invoiceTotal - 0.01)) {
    return 'REFUNDED';
  }
  return 'ISSUED';
}
