import test from "node:test";
import assert from "node:assert/strict";
import { isOrderArchivable } from "../lib/orderArchive.ts";

test("isOrderArchivable allows failed, expired, and unpaid cancelled orders", () => {
  assert.equal(
    isOrderArchivable({ status: "EXPIRED", paymentStatus: "FAILED", isArchived: false }),
    true
  );
  assert.equal(
    isOrderArchivable({ status: "EXPIRED", paymentStatus: "PENDING" }),
    true
  );
  assert.equal(
    isOrderArchivable({ status: "PENDING", paymentStatus: "FAILED" }),
    true
  );
  assert.equal(
    isOrderArchivable({ status: "CANCELLED", paymentStatus: "FAILED" }),
    true
  );
  assert.equal(
    isOrderArchivable({ status: "CANCELLED", paymentStatus: "PENDING" }),
    true
  );
});

test("isOrderArchivable rejects paid, refunded, active, pending-unfailed, and already archived orders", () => {
  assert.equal(
    isOrderArchivable({ status: "SHIPPED", paymentStatus: "PAID", isArchived: false }),
    false
  );
  assert.equal(
    isOrderArchivable({ status: "DELIVERED", paymentStatus: "PAID" }),
    false
  );
  assert.equal(
    isOrderArchivable({ status: "CONFIRMED", paymentStatus: "PAID" }),
    false
  );
  assert.equal(
    isOrderArchivable({ status: "PROCESSING", paymentStatus: "PAID" }),
    false
  );
  assert.equal(
    isOrderArchivable({ status: "CANCELLED", paymentStatus: "PAID" }),
    false
  );
  assert.equal(
    isOrderArchivable({ status: "CANCELLED", paymentStatus: "REFUNDED" }),
    false
  );
  assert.equal(
    isOrderArchivable({ status: "PENDING", paymentStatus: "PENDING" }),
    false
  );
  assert.equal(
    isOrderArchivable({ status: "EXPIRED", paymentStatus: "FAILED", isArchived: true }),
    false
  );
  assert.equal(isOrderArchivable(null), false);
});
