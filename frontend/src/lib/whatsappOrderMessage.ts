const DEFAULT_SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://virasatclub.com";

export interface WhatsAppOrderItem {
  productName?: string;
  selectedSize?: string;
  selectedColor?: string;
  quantity?: number;
  productSlug?: string;
  slug?: string;
  productId?: string | { _id?: string; slug?: string } | null;
}

export interface BuildAdminOrderWhatsAppMessageInput {
  orderId?: string;
  orderNumber: string;
  customerName?: string;
  items?: WhatsAppOrderItem[];
  baseUrl?: string;
}

function getItemSlug(item: WhatsAppOrderItem): string {
  if (item.productSlug) return item.productSlug;
  if (item.slug) return item.slug;
  if (item.productId && typeof item.productId === "object" && item.productId.slug) {
    return item.productId.slug;
  }
  return "";
}

function buildProductUrl(baseUrl: string, item: WhatsAppOrderItem): string | null {
  const slug = getItemSlug(item).trim();
  if (!slug) return null;
  const colorQuery = item.selectedColor?.trim()
    ? `?color=${encodeURIComponent(item.selectedColor.trim())}`
    : "";
  return `${baseUrl}/shop/${encodeURIComponent(slug)}${colorQuery}`;
}

/**
 * Builds the pre-filled WhatsApp message used by admins on `/admin/orders/[id]`
 * to contact customers with their order number, item details, order link, and
 * public product link(s) (accessible even when not signed in / not authorised for the order).
 */
export function buildAdminOrderWhatsAppMessage({
  orderId,
  orderNumber,
  customerName,
  items = [],
  baseUrl,
}: BuildAdminOrderWhatsAppMessageInput): string {
  const origin = (
    baseUrl ||
    (typeof window !== "undefined" ? window.location.origin : "") ||
    DEFAULT_SITE_URL
  ).replace(/\/+$/, "");

  const greetingName = customerName?.trim();
  const lines: string[] = [
    greetingName
      ? `Hello ${greetingName}, this is regarding your order #${orderNumber} from Virasat Club.`
      : `Hello, this is regarding your order #${orderNumber} from Virasat Club.`,
  ];

  const validItems = (items || []).filter((item) => Boolean(item?.productName));
  if (validItems.length > 0) {
    lines.push("", "Order Details:");
    for (const item of validItems) {
      const specs: string[] = [];
      if (item.selectedSize) specs.push(`Size: ${item.selectedSize}`);
      if (item.selectedColor) specs.push(`Color: ${item.selectedColor}`);
      if (typeof item.quantity === "number" && item.quantity > 0) {
        specs.push(`Qty: ${item.quantity}`);
      }
      const specSuffix = specs.length > 0 ? ` (${specs.join(", ")})` : "";
      lines.push(`• ${item.productName}${specSuffix}`);

      const productUrl = buildProductUrl(origin, item);
      if (productUrl) {
        lines.push(`  Product Link: ${productUrl}`);
      }
    }
  }

  if (orderId) {
    lines.push("", `Order Link (sign in required): ${origin}/account/orders/${encodeURIComponent(orderId)}`);
  }

  return lines.join("\n");
}
