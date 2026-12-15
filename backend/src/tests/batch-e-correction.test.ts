import assert from "assert";
import mongoose from "mongoose";
import { connectSafeTestDb } from "./testHelpers";
import { User, UserRole, UserStatus } from "../models/User";
import { Order } from "../models/Order";
import { Fulfillment, FulfillmentStatus } from "../models/Fulfillment";
import { Shipment } from "../models/Shipment";
import { CourierQuote } from "../models/CourierQuote";
import { AuditLog } from "../models/AuditLog";
import {
  createShipment,
  cancelShipment,
  updateShipment,
} from "../controllers/shipmentController";
import { NimbusPostLogisticsProvider } from "../services/logistics/NimbusPostLogisticsProvider";

function makeMockRes() {
  let statusCode = 200;
  let body: any = null;
  const res: any = {
    status(s: number) {
      statusCode = s;
      return res;
    },
    json(b: any) {
      body = b;
      return res;
    },
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
  };
  return res;
}

async function runBatchETests() {
  await connectSafeTestDb();
  const db = mongoose.connection.db!;
  await db.dropDatabase();

  try {
    const admin = await User.create({
      name: "BatchE Admin",
      email: "batche-admin@example.com",
      role: UserRole.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });
    const prodId = new mongoose.Types.ObjectId();
    const varId = new mongoose.Types.ObjectId();

    // 1. already-CANCELLED shipment revert works even with a DIFFERENT idempotencyKey
    const ord1 = await Order.create({
      userId: admin._id,
      orderNumber: "ORD-BE-001",
      items: [
        {
          productId: prodId,
          variantId: varId,
          productName: "Kurta",
          productImage: "/k.jpg",
          selectedColor: "Black",
          selectedSize: "M",
          quantity: 1,
          unitPrice: 1000,
          lineTotal: 1000,
          sku: "SKU-BE-1",
        },
      ],
      shippingAddress: {
        fullName: "Test",
        phone: "9876543210",
        addressLine1: "123 St",
        city: "Lucknow",
        state: "UP",
        postalCode: "226001",
      },
      subtotal: 1000,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1000,
      status: "SHIPPED",
      paymentStatus: "PAID",
    });

    await Fulfillment.create({
      orderId: ord1._id,
      userId: admin._id,
      createdBy: admin._id,
      updatedBy: admin._id,
      status: FulfillmentStatus.HANDED_OVER,
      qc: { status: "PASSED" },
      handedOverAt: new Date(),
      items: [
        {
          orderItemId: (ord1.items[0] as any)._id,
          productId: prodId,
          variantId: varId,
          productName: "Kurta",
          sku: "SKU-BE-1",
          selectedSize: "M",
          selectedColor: "Black",
          quantityOrdered: 1,
          quantityPicked: 1,
          quantityPacked: 1,
        },
      ],
    });

    await Shipment.create({
      orderId: ord1._id,
      userId: admin._id,
      carrier: "Delhivery",
      trackingNumber: "AWB-OLD-1",
      awbNumber: "AWB-OLD-1",
      provider: "manual",
      isManualDispatch: true,
      status: "CANCELLED",
      cancelIdempotencyKey: "OLD-CANCEL-KEY",
      createdBy: admin._id,
      updatedBy: admin._id,
    });

    const cancelRes = makeMockRes();
    let cancelErr: any = null;
    await cancelShipment(
      {
        params: { id: ord1._id.toString() },
        headers: { "idempotency-key": "BRAND-NEW-CANCEL-KEY" },
        body: { reason: "Retry revert" },
        user: { id: admin._id.toString(), role: UserRole.SUPER_ADMIN },
      } as any,
      cancelRes,
      (e: any) => {
        cancelErr = e;
      }
    );
    assert.strictEqual(cancelErr, null, `already-CANCELLED cancel with new key must not fail: ${cancelErr?.message}`);
    assert.strictEqual(cancelRes.statusCode, 200);

    const ord1After = await Order.findById(ord1._id).lean();
    const ful1After = await Fulfillment.findOne({ orderId: ord1._id }).lean();
    assert.strictEqual(ord1After?.status, "PROCESSING", "Order must revert from SHIPPED to PROCESSING");
    assert.strictEqual(ful1After?.status, FulfillmentStatus.READY_TO_SHIP, "Fulfillment must revert to READY_TO_SHIP");
    assert.strictEqual(ful1After?.handedOverAt, undefined, "handedOverAt must be unset");

    // 2. Price/rate fingerprint required & enforced on NimbusPost booking
    const quote = await CourierQuote.create({
      orderId: ord1._id,
      orderNumber: ord1.orderNumber,
      provider: "nimbuspost",
      originPostalCode: "229402",
      destinationPostalCode: "226001",
      orderValuePaise: 100000,
      paymentMode: "prepaid",
      packageDetails: { weightGrams: 500, lengthCm: 30, widthCm: 25, heightCm: 5 },
      packageFingerprint: "fp_test_1",
      availableCouriers: [
        {
          courierId: "14",
          courierCode: "DELHIVERY",
          courierName: "Delhivery Air",
          chargeableWeightGrams: 500,
          forwardRatePaise: 6500,
          codChargesPaise: 0,
          surchargesPaise: 0,
          totalRatePaise: 6500,
          totalRateRupees: 65,
        },
      ],
      excludedCouriers: [],
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      createdBy: admin._id,
    });

    // Missing quotedRatePaise -> 400 COURIER_RATE_MISMATCH
    let missingRateErr: any = null;
    await createShipment(
      {
        params: { id: ord1._id.toString() },
        body: {
          mode: "PROVIDER",
          provider: "nimbuspost",
          quoteId: quote._id.toString(),
          courierId: "14",
          weightGrams: 500,
          lengthCm: 30,
          widthCm: 25,
          heightCm: 5,
        },
        headers: {},
        user: { id: admin._id.toString(), role: UserRole.SUPER_ADMIN },
      } as any,
      makeMockRes(),
      (e: any) => {
        missingRateErr = e;
      }
    );
    assert.strictEqual(missingRateErr?.code, "COURIER_RATE_MISMATCH", "Missing quotedRatePaise must reject with COURIER_RATE_MISMATCH");

    // Matching quotedRatePaise -> books cleanly (stub prototype so no live NimbusPost API call happens)
    const origCreate = NimbusPostLogisticsProvider.prototype.createShipment;
    NimbusPostLogisticsProvider.prototype.createShipment = async () => ({
      providerOrderId: "NP-ORD-1",
      awbNumber: "NP-AWB-1",
      carrier: "Delhivery Air",
      trackingUrl: "https://track.nimbuspost.com/NP-AWB-1",
      status: "LABEL_CREATED",
    } as any);
    const bookRes = makeMockRes();
    let bookErr: any = null;
    try {
      await createShipment(
        {
          params: { id: ord1._id.toString() },
          body: {
            mode: "PROVIDER",
            provider: "nimbuspost",
            quoteId: quote._id.toString(),
            courierId: "14",
            quotedRatePaise: 6500,
            weightGrams: 500,
            lengthCm: 30,
            widthCm: 25,
            heightCm: 5,
          },
          headers: { "idempotency-key": "BOOK-KEY-1" },
          user: { id: admin._id.toString(), role: UserRole.SUPER_ADMIN },
        } as any,
        bookRes,
        (e: any) => {
          bookErr = e;
        }
      );
    } finally {
      NimbusPostLogisticsProvider.prototype.createShipment = origCreate;
    }
    assert.strictEqual(bookErr, null, `Valid quoted booking must succeed: ${bookErr?.message}`);
    assert.strictEqual(bookRes.body?.data?.awbNumber, "NP-AWB-1");

    // 3. Manual dispatch (even with trackViaNimbusPost: true -> provider:'nimbuspost', isManualDispatch:true) allows LABEL_CREATED -> DELIVERED + writes AuditLog
    const ord2 = await Order.create({
      userId: admin._id,
      orderNumber: "ORD-BE-002",
      items: [
        {
          productId: prodId,
          variantId: varId,
          productName: "Kurta",
          productImage: "/k.jpg",
          selectedColor: "Black",
          selectedSize: "M",
          quantity: 1,
          unitPrice: 1000,
          lineTotal: 1000,
          sku: "SKU-BE-2",
        },
      ],
      shippingAddress: {
        fullName: "Test",
        phone: "9876543210",
        addressLine1: "123 St",
        city: "Lucknow",
        state: "UP",
        postalCode: "226001",
      },
      subtotal: 1000,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1000,
      status: "PROCESSING",
      paymentStatus: "PAID",
    });
    await Fulfillment.create({
      orderId: ord2._id,
      userId: admin._id,
      createdBy: admin._id,
      updatedBy: admin._id,
      status: FulfillmentStatus.READY_TO_SHIP,
      qc: { status: "PASSED" },
      items: [
        {
          orderItemId: (ord2.items[0] as any)._id,
          productId: prodId,
          variantId: varId,
          productName: "Kurta",
          sku: "SKU-BE-2",
          selectedSize: "M",
          selectedColor: "Black",
          quantityOrdered: 1,
          quantityPicked: 1,
          quantityPacked: 1,
        },
      ],
    });
    await createShipment(
      {
        params: { id: ord2._id.toString() },
        body: {
          mode: "MANUAL",
          carrier: "BlueDart",
          trackingNumber: "BD-MAN-1",
          trackViaNimbusPost: true,
        },
        headers: {},
        user: { id: admin._id.toString(), role: UserRole.SUPER_ADMIN },
      } as any,
      makeMockRes(),
      (e: any) => {
        if (e) throw e;
      }
    );
    const manShip = await Shipment.findOne({ orderId: ord2._id }).lean();
    assert.strictEqual(manShip?.isManualDispatch, true, "Manual dispatch must set isManualDispatch: true");

    const updRes = makeMockRes();
    let updErr: any = null;
    await updateShipment(
      {
        params: { id: ord2._id.toString() },
        body: { status: "DELIVERED" },
        user: { id: admin._id.toString(), role: UserRole.SUPER_ADMIN },
      } as any,
      updRes,
      (e: any) => {
        updErr = e;
      }
    );
    assert.strictEqual(updErr, null, `Manual LABEL_CREATED->DELIVERED must succeed: ${updErr?.message}`);
    const ord2After = await Order.findById(ord2._id).lean();
    assert.strictEqual(ord2After?.status, "DELIVERED");
    assert(ord2After?.deliveredAt, "deliveredAt must be set");
    const manAudit = await AuditLog.findOne({ action: "ADMIN_MANUAL_SHIPMENT_DELIVERED", entityId: ord2._id }).lean();
    assert(manAudit, "ADMIN_MANUAL_SHIPMENT_DELIVERED audit log must exist");

    // 4. Concurrent-cancel loser: winner cancels & saves CANCELLED, crashes before revert -> loser with fresh key still reverts & returns 200
    const ord3 = await Order.create({
      userId: admin._id,
      orderNumber: "ORD-BE-003",
      items: [
        {
          productId: prodId,
          variantId: varId,
          productName: "Kurta",
          productImage: "/k.jpg",
          selectedColor: "Black",
          selectedSize: "M",
          quantity: 1,
          unitPrice: 1000,
          lineTotal: 1000,
          sku: "SKU-BE-3",
        },
      ],
      shippingAddress: {
        fullName: "Test",
        phone: "9876543210",
        addressLine1: "123 St",
        city: "Lucknow",
        state: "UP",
        postalCode: "226001",
      },
      subtotal: 1000,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1000,
      status: "SHIPPED",
      paymentStatus: "PAID",
    });
    await Fulfillment.create({
      orderId: ord3._id,
      userId: admin._id,
      createdBy: admin._id,
      updatedBy: admin._id,
      status: FulfillmentStatus.HANDED_OVER,
      qc: { status: "PASSED" },
      handedOverAt: new Date(),
      items: [
        {
          orderItemId: (ord3.items[0] as any)._id,
          productId: prodId,
          variantId: varId,
          productName: "Kurta",
          sku: "SKU-BE-3",
          selectedSize: "M",
          selectedColor: "Black",
          quantityOrdered: 1,
          quantityPicked: 1,
          quantityPacked: 1,
        },
      ],
    });
    await Shipment.create({
      orderId: ord3._id,
      userId: admin._id,
      carrier: "Delhivery",
      trackingNumber: "AWB-CONC-1",
      awbNumber: "AWB-CONC-1",
      provider: "manual",
      isManualDispatch: true,
      status: "LABEL_CREATED",
      createdBy: admin._id,
      updatedBy: admin._id,
    });
    const origFindOneAndUpdate = Shipment.findOneAndUpdate.bind(Shipment);
    (Shipment as any).findOneAndUpdate = async (filter: any, update: any, opts: any) => {
      // Simulate winner finishing CANCELLED save between findOne and findOneAndUpdate
      await Shipment.updateOne(
        { _id: filter._id },
        { $set: { status: "CANCELLED", cancelIdempotencyKey: "WINNER-KEY" } }
      );
      return origFindOneAndUpdate(filter, update, opts);
    };
    const loserRes = makeMockRes();
    let loserErr: any = null;
    try {
      await cancelShipment(
        {
          params: { id: ord3._id.toString() },
          headers: { "idempotency-key": "LOSER-FRESH-KEY" },
          body: { reason: "Concurrent cancel" },
          user: { id: admin._id.toString(), role: UserRole.SUPER_ADMIN },
        } as any,
        loserRes,
        (e: any) => {
          loserErr = e;
        }
      );
    } finally {
      (Shipment as any).findOneAndUpdate = origFindOneAndUpdate;
    }
    assert.strictEqual(loserErr, null, `Concurrent-cancel loser must not 409: ${loserErr?.message}`);
    assert.strictEqual(loserRes.statusCode, 200);
    const ord3After = await Order.findById(ord3._id).lean();
    const ful3After = await Fulfillment.findOne({ orderId: ord3._id }).lean();
    assert.strictEqual(ord3After?.status, "PROCESSING", "Concurrent-cancel loser must revert Order");
    assert.strictEqual(ful3After?.status, FulfillmentStatus.READY_TO_SHIP, "Concurrent-cancel loser must revert Fulfillment");

    console.log("BATCH_E_RUNTIME_TESTS_PASSED");
  } finally {
    await db.dropDatabase();
    await mongoose.disconnect();
  }
}

runBatchETests().catch((err) => {
  console.error("BATCH_E_RUNTIME_TESTS_FAILED:", err);
  process.exit(1);
});
