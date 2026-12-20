import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { computeActionChips } from "../lib/adminDashboardUtils.ts";
import {
  shouldShowOrderPaymentActions,
  shouldShowWarehouseShipActions,
} from "../lib/adminOrderDetailUtils.ts";
import {
  countActiveCustomerOrders,
  getOrderStatusBadges,
} from "../lib/orderStatus.ts";

const FRONTEND_SRC = path.resolve(import.meta.dirname, "..");

describe("Deep Audit Remaining Issues (2026-12-20)", () => {
  it("Fix 2: OrdersClient and useOrderStore support paginated loading beyond 20 orders", () => {
    const storeSrc = fs.readFileSync(path.join(FRONTEND_SRC, "store/useOrderStore.ts"), "utf8");
    const ordersClientSrc = fs.readFileSync(
      path.join(FRONTEND_SRC, "components/account/OrdersClient.tsx"),
      "utf8"
    );
    assert.equal(storeSrc.includes('api.get("/orders?page=1&limit=20")'), true);
    assert.equal(storeSrc.includes("fetchMoreOrders"), true);
    assert.equal(ordersClientSrc.includes("Load Older Orders"), true);
    assert.equal(
      countActiveCustomerOrders([
        ...Array.from({ length: 23 }, () => ({ status: "DELIVERED", paymentStatus: "PAID" })),
        { status: "EXPIRED", paymentStatus: "PENDING" },
        { status: "EXPIRED", paymentStatus: "FAILED" },
      ]),
      23
    );
  });

  it("Fix 4: Support and Orders use identical status presentation for pending order", () => {
    const pendingOrder = { status: "PENDING", paymentStatus: "PENDING" };
    const badge = getOrderStatusBadges(pendingOrder)[0];
    const supportSrc = fs.readFileSync(
      path.join(FRONTEND_SRC, "components/support/CustomerSupportClient.tsx"),
      "utf8"
    );
    assert.equal(supportSrc.includes("getOrderStatusBadges(ord)[0]"), true);
    assert.equal(supportSrc.includes("isExpiredUnpaidOrder(ord)"), true);
    assert.equal(badge.label.length > 0, true);
  });

  it("Fix 5: Settings page disables save and inputs on load failure and offers Retry", () => {
    const settingsSrc = fs.readFileSync(
      path.join(FRONTEND_SRC, "app/(admin)/admin/settings/page.tsx"),
      "utf8"
    );
    assert.equal(settingsSrc.includes("const [loadFailed, setLoadFailed] = useState(false);"), true);
    assert.equal(settingsSrc.includes("disabled={loading || loadFailed || saving"), true);
    assert.equal(settingsSrc.includes("Retry"), true);
  });

  it("Fix 6: Inventory page fetches ACTIVE products only and labels Active Products/SKUs/Units", () => {
    const invSrc = fs.readFileSync(
      path.join(FRONTEND_SRC, "app/(admin)/admin/inventory/page.tsx"),
      "utf8"
    );
    assert.equal(invSrc.includes("&status=ACTIVE"), true);
    assert.equal(invSrc.includes("Active Products"), true);
    assert.equal(invSrc.includes("Active SKUs"), true);
    assert.equal(invSrc.includes("Active Units"), true);
  });

  it("Fix 8: computeActionChips includes unresolved reconciliations, pending refunds, open tickets, GST exceptions", () => {
    const chips = computeActionChips({
      failedWebhooks: 0,
      failedPayments: 6,
      failedEmails: 0,
      lowStockProducts: 0,
      pendingRefundsCount: 1,
      pendingRefundsAmount: 1,
      unresolvedReconciliations: 1,
      openSupportTickets: 1,
      gstExceptionsCount: 4,
    });
    const ids = chips.map((c) => c.id);
    assert.deepEqual(ids, [
      "payments",
      "paymentReconciliation",
      "pendingRefunds",
      "openSupportTickets",
      "gstExceptions",
    ]);

    const empty = computeActionChips({
      failedWebhooks: 0,
      failedPayments: 0,
      failedEmails: 0,
      lowStockProducts: 0,
      pendingRefundsCount: 0,
      unresolvedReconciliations: 0,
      openSupportTickets: 0,
      gstExceptionsCount: 0,
    });
    assert.equal(empty.length, 0);
  });

  it("Fix 9: GST Refunds tab does not show COMPLETED settlement for FAILED refunds", () => {
    const gstSrc = fs.readFileSync(
      path.join(FRONTEND_SRC, "app/(admin)/admin/gst-accounting/page.tsx"),
      "utf8"
    );
    assert.equal(gstSrc.includes('rf.status === "FAILED"'), true);
    assert.equal(gstSrc.includes('? "RECONCILIATION_REQUIRED"'), true);
  });

  it("Fix 10: Payment and warehouse ship actions hidden on refunded and cancelled orders", () => {
    assert.equal(
      shouldShowOrderPaymentActions({ status: "DELIVERED", paymentStatus: "REFUNDED" }),
      false
    );
    assert.equal(
      shouldShowOrderPaymentActions({ status: "CANCELLED", paymentStatus: "PENDING" }),
      false
    );
    assert.equal(
      shouldShowOrderPaymentActions({ status: "PENDING", paymentStatus: "FAILED" }),
      true
    );

    assert.equal(
      shouldShowWarehouseShipActions({ status: "CANCELLED", paymentStatus: "REFUNDED" }),
      false
    );
    assert.equal(
      shouldShowWarehouseShipActions({ status: "DELIVERED", paymentStatus: "REFUNDED" }),
      false
    );
    assert.equal(
      shouldShowWarehouseShipActions({ status: "CONFIRMED", paymentStatus: "PAID" }),
      true
    );
  });

  it("Fix 11: Products colour filter excludes archived products; Notifications channel includes IN_APP", () => {
    const prodSrc = fs.readFileSync(
      path.join(FRONTEND_SRC, "app/(admin)/admin/products/page.tsx"),
      "utf8"
    );
    const notifSrc = fs.readFileSync(
      path.join(FRONTEND_SRC, "app/(admin)/admin/notifications/page.tsx"),
      "utf8"
    );
    assert.equal(prodSrc.includes('if (statusFilter !== "ARCHIVED" && p.status === "ARCHIVED") return;'), true);
    assert.equal(notifSrc.includes('<option value="IN_APP">In-App</option>'), true);
  });

  it("Fix 12: System Health Captured label clarifies excl. refunded", () => {
    const healthSrc = fs.readFileSync(
      path.join(FRONTEND_SRC, "app/(admin)/admin/system-health/page.tsx"),
      "utf8"
    );
    assert.equal(healthSrc.includes("Captured (excl. refunded):"), true);
  });
});
