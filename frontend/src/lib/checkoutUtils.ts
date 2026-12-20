export interface CheckoutCartItemLike {
  isAvailable?: boolean;
  quantity?: number;
}

export interface CheckoutCartState {
  hasItems: boolean;
  availableCount: number;
  unavailableCount: number;
  hasOnlyInvalidItems: boolean;
  canCheckout: boolean;
  blockReason: string | null;
}

export function getCheckoutCartState(
  items: CheckoutCartItemLike[],
  finalPayableTotal: number
): CheckoutCartState {
  const hasItems = items.length > 0;
  const availableCount = items.filter((item) => item.isAvailable !== false).length;
  const unavailableCount = items.length - availableCount;
  const hasOnlyInvalidItems = hasItems && availableCount === 0;

  if (!hasItems) {
    return {
      hasItems: false,
      availableCount: 0,
      unavailableCount: 0,
      hasOnlyInvalidItems: false,
      canCheckout: false,
      blockReason: "Your bag is empty. Add items before placing an order.",
    };
  }

  if (availableCount === 0 || unavailableCount > 0) {
    return {
      hasItems: true,
      availableCount,
      unavailableCount,
      hasOnlyInvalidItems,
      canCheckout: false,
      blockReason:
        availableCount === 0
          ? "Items in your bag are no longer available. Please remove them or choose another option."
          : "Some items in your bag are unavailable. Please review your bag before placing an order.",
    };
  }

  if (!Number.isFinite(finalPayableTotal) || finalPayableTotal <= 0) {
    return {
      hasItems: true,
      availableCount,
      unavailableCount: 0,
      hasOnlyInvalidItems: false,
      canCheckout: false,
      blockReason: "Order total must be greater than ₹0 to place an order.",
    };
  }

  return {
    hasItems: true,
    availableCount,
    unavailableCount: 0,
    hasOnlyInvalidItems: false,
    canCheckout: true,
    blockReason: null,
  };
}

export function canPlaceCheckoutOrder(params: {
  items: CheckoutCartItemLike[];
  finalPayableTotal: number;
  selectedAddressId: string | null;
  isUnserviceable: boolean;
  isLoadingOrder: boolean;
  isPaymentProcessing: boolean;
  isCompositionBlocked: boolean;
}): boolean {
  const cartState = getCheckoutCartState(params.items, params.finalPayableTotal);
  return (
    cartState.canCheckout &&
    Boolean(params.selectedAddressId) &&
    !params.isUnserviceable &&
    !params.isLoadingOrder &&
    !params.isPaymentProcessing &&
    !params.isCompositionBlocked
  );
}
