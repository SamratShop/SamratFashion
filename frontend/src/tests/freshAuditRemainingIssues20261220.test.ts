import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { canPlaceCheckoutOrder, getCheckoutCartState } from "../lib/checkoutUtils.ts";
import { getProductFaqs } from "../lib/seo.ts";
import {
  STORE_DELIVERY_ESTIMATE,
  STORE_DISPATCH_PROMISE,
  STORE_STUDIO_LOCATION,
} from "../lib/storeSettingsDefaults.ts";

test("Fix 2: Empty and all-stale carts disable place-order everywhere; valid cart enables it", () => {
  const emptyState = getCheckoutCartState([], 0);
  assert.strictEqual(emptyState.canCheckout, false);
  assert.strictEqual(
    canPlaceCheckoutOrder({
      items: [],
      finalPayableTotal: 0,
      selectedAddressId: "addr1",
      isUnserviceable: false,
      isLoadingOrder: false,
      isPaymentProcessing: false,
      isCompositionBlocked: false,
    }),
    false
  );

  const staleCartItems = [{ isAvailable: false, quantity: 2 }];
  const staleState = getCheckoutCartState(staleCartItems, 0);
  assert.strictEqual(staleState.canCheckout, false);
  assert.strictEqual(staleState.hasOnlyInvalidItems, true);
  assert.strictEqual(
    canPlaceCheckoutOrder({
      items: staleCartItems,
      finalPayableTotal: 0,
      selectedAddressId: "addr1",
      isUnserviceable: false,
      isLoadingOrder: false,
      isPaymentProcessing: false,
      isCompositionBlocked: false,
    }),
    false
  );

  const validCartItems = [{ isAvailable: true, quantity: 1 }];
  assert.strictEqual(
    canPlaceCheckoutOrder({
      items: validCartItems,
      finalPayableTotal: 899,
      selectedAddressId: "addr1",
      isUnserviceable: false,
      isLoadingOrder: false,
      isPaymentProcessing: false,
      isCompositionBlocked: false,
    }),
    true
  );

  const checkoutSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/checkout/CheckoutClient.tsx"),
    "utf8"
  );
  assert.ok(checkoutSrc.includes("canPlaceCheckoutOrder"), "CheckoutClient must use canPlaceCheckoutOrder");
});

test("Fix 4: Single delivery promise & consistent Raebareli location across storefront", () => {
  assert.ok(STORE_DISPATCH_PROMISE.includes("24–48 business hours"));
  assert.ok(STORE_DELIVERY_ESTIMATE.includes("3–5 business days"));
  assert.ok(!STORE_STUDIO_LOCATION.toLowerCase().includes("lucknow"));

  const files = [
    "src/components/ui/Navbar.tsx",
    "src/components/ui/Footer.tsx",
    "src/components/checkout/CheckoutClient.tsx",
    "src/components/catalog/PDPClient.tsx",
    "src/app/(storefront)/shipping-returns/page.tsx",
    "src/app/(storefront)/terms/page.tsx",
    "src/app/(storefront)/support/page.tsx",
    "src/components/support/CustomerSupportClient.tsx",
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
    assert.ok(!/RAEBARELI,\s*LUCKNOW/i.test(content), `${rel} must not contain RAEBARELI, LUCKNOW`);
    assert.ok(
      content.includes("STORE_DISPATCH_PROMISE") ||
        content.includes("STORE_STUDIO_LOCATION"),
      `${rel} must source copy from storeSettingsDefaults`
    );
  }
});

test("Fix 5 & 6: Product-specific FAQs, S-2XL size range, no unverifiable fabric claims, clean spacing", () => {
  const utilityFaqs = getProductFaqs({
    name: "Classic 4-Pocket Utility Shirt Jacket",
    slug: "classic-4-pocket-utility-shirt-jacket",
    variants: [{ size: "S" }, { size: "2XL" }],
  });
  assert.strictEqual(
    utilityFaqs[0].q,
    "How do I choose the right Classic 4-Pocket Utility Shirt Jacket size?"
  );

  const anatomySrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/storefront/GarmentAnatomySection.tsx"),
    "utf8"
  );
  assert.ok(anatomySrc.includes('metric: "S–2XL"'));
  assert.ok(!anatomySrc.includes("50+ WASH ZERO-FADE TESTED"));
  assert.ok(!anatomySrc.includes("100% COMBED LONG-STAPLE COTTON"));
  assert.ok(!anatomySrc.includes("ENZYME WASH ZERO-ITCH FINISH"));

  const productCardSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/catalog/ProductCard.tsx"),
    "utf8"
  );
  assert.ok(productCardSrc.includes("`Save ${discountPct}%`"));
  assert.ok(productCardSrc.includes("`+${extraColorCount} more`"));

  const footerSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/ui/Footer.tsx"),
    "utf8"
  );
  assert.ok(footerSrc.includes("VIRASAT CLUB. ALL RIGHTS RESERVED."));
  assert.ok(!footerSrc.includes('{"© "}{new Date().getFullYear()}{" VIRASAT CLUB'));
});

test("Corrections 1-3: Cart SKU/empty-label guard, consistent Checkout delivery title, and distinct customer labels", () => {
  const cartSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/(storefront)/cart/page.tsx"),
    "utf8"
  );
  assert.ok(cartSrc.includes("SKU: ${item.variantDetails.sku}"));
  assert.ok(cartSrc.includes("item.variantDetails?.color || item.variantDetails?.size"));

  const checkoutSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/checkout/CheckoutClient.tsx"),
    "utf8"
  );
  assert.ok(checkoutSrc.includes("Standard Express Delivery ({STORE_DELIVERY_ESTIMATE})"));
  assert.ok(!checkoutSrc.includes("serviceability.estimatedDays ?"));

  const adminDashSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/(admin)/admin/page.tsx"),
    "utf8"
  );
  assert.ok(adminDashSrc.includes("Registered Customers"));
  assert.ok(adminDashSrc.includes("Customer-role accounts"));

  const adminCustSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/(admin)/admin/customers/page.tsx"),
    "utf8"
  );
  assert.ok(adminCustSrc.includes("Customers (incl. order-placing accounts)"));
});
