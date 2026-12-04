/**
 * Returns the configured return window in days (defaults to 7 days from delivery).
 * Single source of truth shared by returnController and loyaltyService.
 */
export function getReturnWindowDays(): number {
  const raw = parseInt(process.env.RETURN_WINDOW_DAYS || "7", 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 7;
}

/**
 * Flat customer loyalty earn rate: 5% of final paid amount (1 point = ₹1).
 */
export const CUSTOMER_LOYALTY_EARN_RATE = 0.05;
