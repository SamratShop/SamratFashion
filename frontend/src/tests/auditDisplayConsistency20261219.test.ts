import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { countActiveCustomerOrders } from "../lib/orderStatus.ts";
import {
  buildAdminOrderTimelineStages,
  shouldShowInitiateReturn,
  getAdminOrderFinancialDisplay,
  getWarehouseCompletionLabel,
} from "../lib/adminOrderDetailUtils.ts";
import { formatLedgerQuantity, isNegativeLedgerMovement } from "../lib/inventoryUtils.ts";

const FRONTEND_SRC = path.resolve(import.meta.dirname, "..");

describe("Audit Display/Consistency Fixes (2026-12-19)", () => {
  it("Fix 1: Customer-facing storefront pages contain no 'Samrat Fashion' brand leak", () => {
    const supportPage = fs.readFileSync(
      path.join(FRONTEND_SRC, "app/(storefront)/support/page.tsx"),
      "utf8"
    );
    assert.equal(/samrat\s+fashion/i.test(supportPage), false);
  });

  it("Fix 3: countActiveCustomerOrders matches /account/orders list (excludes expired unpaid attempts)", () => {
    const customerOrders = [
      { status: "PENDING", paymentStatus: "FAILED" }, // SF-2026-538411
      { status: "EXPIRED", paymentStatus: "PENDING" }, // expired unpaid attempt
    ];
    assert.equal(countActiveCustomerOrders(customerOrders), 1);

    // An expired order that WAS paid/refunded is still counted
    assert.equal(
      countActiveCustomerOrders([
        { status: "EXPIRED", paymentStatus: "PAID" },
        { status: "EXPIRED", paymentStatus: "PENDING" },
      ]),
      1
    );
  });

  it("Fix 6a: SF-2026-608948 timeline is ordered, payment complete, no INITIATE RETURN, warehouse not contradictory", () => {
    const sf608948 = {
      status: "DELIVERED",
      paymentStatus: "REFUNDED",
      createdAt: "2026-12-06T12:00:00.000Z", // 17:30 IST
      updatedAt: "2026-12-07T18:04:00.000Z", // 23:34 IST (bumped by return/refund!)
    };
    const shipment = {
      deliveredAt: "2026-12-06T12:03:00.000Z", // 17:33 IST
    };
    const payment = {
      status: "REFUNDED",
      createdAt: "2026-12-06T12:00:30.000Z",
      updatedAt: "2026-12-07T18:04:00.000Z",
    };
    const fulfillment = { status: "READY_TO_SHIP" };
    const returns = [{ _id: "ret1", status: "APPROVED", refundStatus: "PROCESSED", items: [{ quantity: 1 }] }];

    const stages = buildAdminOrderTimelineStages({
      order: sf608948,
      payment,
      shipment,
      fulfillment,
      refunds: [{ status: "PROCESSED" }],
    });

    const paymentStage = stages.find((s) => s.id === "payment");
    assert.equal(paymentStage?.status, "complete");

    const completedDates = stages
      .filter((s) => s.status === "complete" && s.date)
      .map((s) => new Date(s.date!).getTime());
    for (let i = 1; i < completedDates.length; i++) {
      assert.ok(
        completedDates[i] >= completedDates[i - 1],
        `Stage ${i} timestamp must not precede stage ${i - 1}`
      );
    }

    assert.equal(
      shouldShowInitiateReturn({ order: sf608948, returns, canManageReturnsAction: true }),
      false
    );
    assert.equal(
      getWarehouseCompletionLabel({ fulfillmentStatus: "READY_TO_SHIP", orderStatus: "DELIVERED" }),
      "Fulfillment Complete (Delivered)"
    );
  });

  it("Fix 6b: SF-2026-644210 cancelled order financials show 36 / -4 / 32 and payment complete", () => {
    const sf644210 = {
      status: "CANCELLED",
      paymentStatus: "REFUNDED",
      subtotal: 0,
      discount: 0,
      shipping: 0,
      total: 0,
      initialSubtotal: 36,
      initialDiscount: 4,
      initialShipping: 0,
      initialTotal: 32,
      createdAt: "2026-12-10T10:00:00.000Z",
    };
    const fin = getAdminOrderFinancialDisplay(sf644210);
    assert.deepEqual(fin, { subtotal: 36, discount: 4, shipping: 0, total: 32 });

    const stages = buildAdminOrderTimelineStages({ order: sf644210 });
    assert.equal(stages.find((s) => s.id === "payment")?.status, "complete");
  });

  it("Fix 7: Inventory ledger sign formatting handles negative, positive, zero, and SALE", () => {
    assert.equal(formatLedgerQuantity("MANUAL_ADJUSTMENT", -40), "-40");
    assert.equal(formatLedgerQuantity("ADJUSTMENT", -8), "-8");
    assert.equal(formatLedgerQuantity("RETURN_RESTOCK", 1), "+1");
    assert.equal(formatLedgerQuantity("MANUAL_ADJUSTMENT", 0), "0");
    assert.equal(formatLedgerQuantity("SALE", 3), "-3");
    assert.equal(formatLedgerQuantity("SALE", -3), "-3");
    assert.equal(isNegativeLedgerMovement("MANUAL_ADJUSTMENT", -40), true);
    assert.equal(isNegativeLedgerMovement("RETURN_RESTOCK", 1), false);
    assert.equal(isNegativeLedgerMovement("MANUAL_ADJUSTMENT", 0), false);
  });

  it("Fix 8: CheckoutClient does not show 'Estimated Tax ₹0' and shows GST included label", () => {
    const checkoutSrc = fs.readFileSync(
      path.join(FRONTEND_SRC, "components/checkout/CheckoutClient.tsx"),
      "utf8"
    );
    assert.equal(checkoutSrc.includes("Estimated Tax"), false);
    assert.equal(checkoutSrc.includes("Included in prices"), true);
  });

  it("Fix 9: Admin settings and system-health gate initial render on loading skeleton", () => {
    const settingsSrc = fs.readFileSync(
      path.join(FRONTEND_SRC, "app/(admin)/admin/settings/page.tsx"),
      "utf8"
    );
    const healthSrc = fs.readFileSync(
      path.join(FRONTEND_SRC, "app/(admin)/admin/system-health/page.tsx"),
      "utf8"
    );
    assert.equal(settingsSrc.includes("if (loading && !hasLoaded)"), true);
    assert.equal(settingsSrc.includes('aria-label="Loading store settings"'), true);
    assert.equal(healthSrc.includes("if (loading && !data && !services)"), true);
    assert.equal(healthSrc.includes('aria-label="Loading system health"'), true);
    assert.equal(healthSrc.includes('loading && !services ? "CHECKING..."'), true);
  });
});
