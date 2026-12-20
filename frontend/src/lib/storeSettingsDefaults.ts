export interface StoreSettings {
  freeShippingThreshold: number;
  standardShippingFee: number;
}

/**
 * Fallback values match the backend defaults so the first paint is stable when
 * the settings endpoint is unreachable.
 */
export const DEFAULT_STORE_SETTINGS: StoreSettings = {
  freeShippingThreshold: 999,
  standardShippingFee: 100,
};

/**
 * Canonical delivery promise & studio location copy shared across PDP, Checkout,
 * Navbar, Footer, Support, Terms, Shipping Policy, and SEO schemas.
 * Conservative estimate used across all customer-facing surfaces.
 */
export const STORE_DISPATCH_PROMISE = "Dispatched within 24–48 business hours";
export const STORE_DELIVERY_ESTIMATE =
  "3–5 business days (metro) and 4–7 business days (non-metro) across India";
export const STORE_STUDIO_LOCATION = "Raebareli, Uttar Pradesh, India";
export const STORE_STUDIO_LOCATION_CITY_STATE = "Raebareli, Uttar Pradesh";
export const STORE_STUDIO_LOCATION_SHORT = "RAEBARELI, UP, INDIA";

/**
 * Formats the free-shipping threshold consistently with backend eligibility
 * (`eligibleSubtotal >= freeShippingThreshold`, and `threshold <= 0` means all orders ship free).
 */
export function formatFreeShippingRule(
  threshold: number,
  options?: { uppercase?: boolean; includeDomestic?: boolean }
): string {
  const safeThreshold = Number.isFinite(threshold) ? Math.max(0, Math.round(threshold)) : 0;
  let text: string;
  if (safeThreshold <= 0) {
    text = options?.includeDomestic
      ? "Free domestic shipping on all orders"
      : "Free shipping on all orders";
  } else {
    const formatted = safeThreshold.toLocaleString("en-IN");
    text = options?.includeDomestic
      ? `Free domestic shipping on orders ₹${formatted}+`
      : `Free shipping on orders ₹${formatted}+`;
  }
  return options?.uppercase ? text.toUpperCase() : text;
}
