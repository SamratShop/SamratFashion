import assert from "node:assert/strict";
import mongoose from "mongoose";
import { isOrderArchivable } from "../utils/orderArchive";
import { connectSafeTestDb } from "./testHelpers";
import { Order } from "../models/Order";
import { User, UserRole, UserStatus } from "../models/User";
import { AuditLog } from "../models/AuditLog";
import { getOrders, bulkArchiveOrders, archiveAllExpiredOrders } from "../controllers/adminController";

function createMockRes() {
  const res: {
    statusCode: number;
    body: any;
    status: (code: number) => any;
    json: (body: any) => any;
  } = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: any) {
      this.body = body;
      return this;
    },
  };
  return res;
}

async function runOrderArchiveTests(): Promise<void> {
  // Pure unit checks for isOrderArchivable
  assert.equal(isOrderArchivable({ status: "EXPIRED", paymentStatus: "FAILED" }), true);
  assert.equal(isOrderArchivable({ status: "EXPIRED", paymentStatus: "PENDING" }), true);
  assert.equal(isOrderArchivable({ status: "PENDING", paymentStatus: "FAILED" }), true);
  assert.equal(isOrderArchivable({ status: "CANCELLED", paymentStatus: "FAILED" }), true);
  assert.equal(isOrderArchivable({ status: "CANCELLED", paymentStatus: "PENDING" }), true);
  assert.equal(isOrderArchivable({ status: "SHIPPED", paymentStatus: "PAID" }), false);
  assert.equal(isOrderArchivable({ status: "CANCELLED", paymentStatus: "PAID" }), false);
  assert.equal(isOrderArchivable({ status: "CANCELLED", paymentStatus: "REFUNDED" }), false);
  assert.equal(isOrderArchivable({ status: "PENDING", paymentStatus: "PENDING" }), false);
  assert.equal(isOrderArchivable({ status: "EXPIRED", paymentStatus: "FAILED", isArchived: true }), false);
  console.log("PASS: isOrderArchivable unit rules");

  await connectSafeTestDb();

  const adminId = new mongoose.Types.ObjectId();
  const customerId = new mongoose.Types.ObjectId();
  const productId = new mongoose.Types.ObjectId();
  const variantId = new mongoose.Types.ObjectId();
  const suffix = Date.now();
  const createdOrderIds: mongoose.Types.ObjectId[] = [];

  try {
    await User.create([
      {
        _id: adminId,
        name: "Archive Test Admin",
        email: `archive-admin-${suffix}@test.local`,
        passwordHash: "hashed",
        role: UserRole.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
      },
      {
        _id: customerId,
        name: "Archive Test Customer",
        email: `archive-cust-${suffix}@test.local`,
        passwordHash: "hashed",
        role: UserRole.CUSTOMER,
        status: UserStatus.ACTIVE,
      },
    ]);

    const baseOrderFields = {
      userId: customerId,
      items: [
        {
          productId,
          variantId,
          productName: "Test Jacket",
          productImage: "/test.jpg",
          selectedSize: "M",
          selectedColor: "Black",
          quantity: 1,
          unitPrice: 500,
          lineTotal: 500,
        },
      ],
      shippingAddress: {
        fullName: "Test Customer",
        phone: "9999999999",
        addressLine1: "123 Test St",
        city: "Lucknow",
        state: "Uttar Pradesh",
        postalCode: "226001",
        country: "India",
        addressType: "HOME" as const,
      },
      subtotal: 500,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 500,
      currency: "INR",
    };

    const failedOrder = await Order.create({
      ...baseOrderFields,
      orderNumber: `SF-ARCH-FAIL-${suffix}`,
      status: "EXPIRED",
      paymentStatus: "FAILED",
    });
    const paidOrder = await Order.create({
      ...baseOrderFields,
      orderNumber: `SF-ARCH-PAID-${suffix}`,
      status: "SHIPPED",
      paymentStatus: "PAID",
    });
    createdOrderIds.push(failedOrder._id, paidOrder._id);

    // 1. Archiving mixed [failedOrder, paidOrder]: failed succeeds, paid is rejected
    const archiveRes = createMockRes();
    await bulkArchiveOrders(
      {
        user: { id: adminId.toString(), role: UserRole.SUPER_ADMIN },
        body: {
          orderIds: [failedOrder._id.toString(), paidOrder._id.toString()],
          archived: true,
        },
      } as any,
      archiveRes as any
    );

    assert.equal(archiveRes.statusCode, 200);
    assert.equal(archiveRes.body?.data?.updatedCount, 1);
    assert.equal(archiveRes.body?.data?.rejectedCount, 1);

    const reloadedFailed = await Order.findById(failedOrder._id).lean();
    const reloadedPaid = await Order.findById(paidOrder._id).lean();
    assert.equal(reloadedFailed?.isArchived, true);
    assert.ok(reloadedFailed?.archivedAt);
    assert.equal(reloadedPaid?.isArchived, false);
    console.log("PASS: bulkArchiveOrders archives failed order and rejects paid order");

    // 2. Default getOrders excludes archived; archived=true returns only archived
    const activeListRes = createMockRes();
    await getOrders(
      {
        query: { search: `SF-ARCH-`, page: "1", limit: "20" },
      } as any,
      activeListRes as any
    );
    assert.equal(activeListRes.statusCode, 200);
    const activeOrderNumbers = (activeListRes.body?.data?.items || []).map((o: any) => o.orderNumber);
    assert.ok(!activeOrderNumbers.includes(failedOrder.orderNumber));
    assert.ok(activeOrderNumbers.includes(paidOrder.orderNumber));
    assert.ok((activeListRes.body?.data?.summary?.archivedOrders ?? 0) >= 1);

    const archivedListRes = createMockRes();
    await getOrders(
      {
        query: { search: `SF-ARCH-`, archived: "true", page: "1", limit: "20" },
      } as any,
      archivedListRes as any
    );
    assert.equal(archivedListRes.statusCode, 200);
    const archivedOrderNumbers = (archivedListRes.body?.data?.items || []).map((o: any) => o.orderNumber);
    assert.deepEqual(archivedOrderNumbers, [failedOrder.orderNumber]);
    console.log("PASS: getOrders filters archived vs active orders and reports summary.archivedOrders");

    // 3. Restoring archived order puts it back in active list
    const restoreRes = createMockRes();
    await bulkArchiveOrders(
      {
        user: { id: adminId.toString(), role: UserRole.SUPER_ADMIN },
        body: {
          orderIds: [failedOrder._id.toString()],
          archived: false,
        },
      } as any,
      restoreRes as any
    );
    assert.equal(restoreRes.statusCode, 200);
    assert.equal(restoreRes.body?.data?.updatedCount, 1);

    const restoredDoc = await Order.findById(failedOrder._id).lean();
    assert.equal(restoredDoc?.isArchived, false);
    assert.equal(restoredDoc?.archivedAt, undefined);

    const auditCount = await AuditLog.countDocuments({
      entityId: failedOrder._id,
      action: { $in: ["ADMIN_ORDER_ARCHIVED", "ADMIN_ORDER_UNARCHIVED"] },
    });
    assert.equal(auditCount, 2);
    console.log("PASS: bulkArchiveOrders restores archived order and writes audit logs");

    // 4. archiveAllExpiredOrders archives restored failedOrder but never touches paidOrder
    const batchRes = createMockRes();
    await archiveAllExpiredOrders(
      {
        user: { id: adminId.toString(), role: UserRole.SUPER_ADMIN },
      } as any,
      batchRes as any
    );
    assert.equal(batchRes.statusCode, 200);
    assert.ok((batchRes.body?.data?.archivedCount ?? 0) >= 1);

    const afterBatchFailed = await Order.findById(failedOrder._id).lean();
    const afterBatchPaid = await Order.findById(paidOrder._id).lean();
    assert.equal(afterBatchFailed?.isArchived, true);
    assert.equal(afterBatchPaid?.isArchived, false);
    console.log("PASS: archiveAllExpiredOrders archives failed/expired orders without touching paid orders");
  } finally {
    await AuditLog.deleteMany({ entityId: { $in: createdOrderIds } });
    await Order.deleteMany({ _id: { $in: createdOrderIds } });
    await User.deleteMany({ _id: { $in: [adminId, customerId] } });
    await mongoose.disconnect();
  }
}

runOrderArchiveTests().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
