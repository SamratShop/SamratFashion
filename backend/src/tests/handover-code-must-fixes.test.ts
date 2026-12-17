import assert from "assert";
import mongoose from "mongoose";
import { connectSafeTestDb } from "./testHelpers";
import { User, UserRole, UserStatus } from "../models/User";
import { Order } from "../models/Order";
import { Fulfillment, FulfillmentStatus } from "../models/Fulfillment";
import { Shipment } from "../models/Shipment";
import { CourierQuote } from "../models/CourierQuote";
import { ReturnRequest } from "../models/ReturnRequest";
import { createShipment } from "../controllers/shipmentController";
import { getAdminReturns } from "../controllers/returnController";
import { getDashboardMetrics } from "../controllers/adminController";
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

async function runHandoverTests() {
  await connectSafeTestDb();
  const db = mongoose.connection.db!;
  await db.dropDatabase();

  try {
    const admin = await User.create({
      name: "Handover Admin",
      email: "handover-admin@example.com",
      role: UserRole.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });
    const prodId = new mongoose.Types.ObjectId();
    const varId = new mongoose.Types.ObjectId();

    // 1. Cancel-vs-book race: order cancelled concurrently during provider.createShipment
    const ordRace = await Order.create({
      userId: admin._id,
      orderNumber: "ORD-HO-RACE-1",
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
          sku: "SKU-HO-1",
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
      orderId: ordRace._id,
      userId: admin._id,
      createdBy: admin._id,
      updatedBy: admin._id,
      status: FulfillmentStatus.READY_TO_SHIP,
      qc: { status: "PASSED" },
      items: [
        {
          orderItemId: (ordRace.items[0] as any)._id,
          productId: prodId,
          variantId: varId,
          productName: "Kurta",
          sku: "SKU-HO-1",
          selectedSize: "M",
          selectedColor: "Black",
          quantityOrdered: 1,
          quantityPicked: 1,
          quantityPacked: 1,
        },
      ],
    });

    const quote = await CourierQuote.create({
      orderId: ordRace._id,
      orderNumber: ordRace.orderNumber,
      provider: "nimbuspost",
      originPostalCode: "229402",
      destinationPostalCode: "226001",
      orderValuePaise: 100000,
      paymentMode: "prepaid",
      packageDetails: { weightGrams: 500, lengthCm: 30, widthCm: 25, heightCm: 5 },
      packageFingerprint: "fp_ho_1",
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

    const origCreate = NimbusPostLogisticsProvider.prototype.createShipment;
    const origCancel = NimbusPostLogisticsProvider.prototype.cancelShipment;
    let voidCalledAwb = "";
    NimbusPostLogisticsProvider.prototype.createShipment = async () => {
      // Simulate concurrent cancel+refund landing while provider call is in-flight
      await Order.updateOne(
        { _id: ordRace._id },
        { $set: { status: "CANCELLED", paymentStatus: "REFUNDED" } }
      );
      return {
        providerOrderId: "NP-RACE-1",
        awbNumber: "NP-AWB-RACE-1",
        carrier: "Delhivery Air",
        trackingUrl: "https://track.nimbuspost.com/NP-AWB-RACE-1",
        status: "LABEL_CREATED",
      } as any;
    };
    NimbusPostLogisticsProvider.prototype.cancelShipment = async (_pid: string, awb?: string) => {
      voidCalledAwb = awb || "";
      return { success: true } as any;
    };

    const origLogisticsProvider = process.env.LOGISTICS_PROVIDER;
    const origNimbusApiKey = process.env.NIMBUSPOST_API_KEY;
    const origNimbusApiSecret = process.env.NIMBUSPOST_API_SECRET;
    process.env.LOGISTICS_PROVIDER = "nimbuspost";
    process.env.NIMBUSPOST_API_KEY = process.env.NIMBUSPOST_API_KEY || "test_np_key";
    process.env.NIMBUSPOST_API_SECRET = process.env.NIMBUSPOST_API_SECRET || "test_np_secret";

    let raceErr: any = null;
    try {
      await createShipment(
        {
          params: { id: ordRace._id.toString() },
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
          headers: { "idempotency-key": "HO-RACE-KEY" },
          user: { id: admin._id.toString(), role: UserRole.SUPER_ADMIN },
        } as any,
        makeMockRes(),
        (e: any) => {
          raceErr = e;
        }
      );
    } finally {
      NimbusPostLogisticsProvider.prototype.createShipment = origCreate;
      NimbusPostLogisticsProvider.prototype.cancelShipment = origCancel;
      if (origLogisticsProvider === undefined) delete process.env.LOGISTICS_PROVIDER;
      else process.env.LOGISTICS_PROVIDER = origLogisticsProvider;
      if (origNimbusApiKey === undefined) delete process.env.NIMBUSPOST_API_KEY;
      else process.env.NIMBUSPOST_API_KEY = origNimbusApiKey;
      if (origNimbusApiSecret === undefined) delete process.env.NIMBUSPOST_API_SECRET;
      else process.env.NIMBUSPOST_API_SECRET = origNimbusApiSecret;
    }

    assert.strictEqual(raceErr?.code, "ORDER_CANCELLED_DURING_BOOKING");
    assert.strictEqual(voidCalledAwb, "NP-AWB-RACE-1", "Concurrent cancel must trigger AWB void");
    const ordRaceAfter = await Order.findById(ordRace._id).lean();
    const shipRaceAfter = await Shipment.findOne({ orderId: ordRace._id }).lean();
    assert.strictEqual(ordRaceAfter?.status, "CANCELLED", "Order must remain CANCELLED");
    assert.strictEqual(shipRaceAfter?.status, "CANCELLED", "Voided shipment must be CANCELLED");

    // 2. getAdminReturns returns populated orderNumber, valid createdAt, and ACCEPTED in approved count
    await ReturnRequest.create({
      orderId: ordRace._id,
      userId: admin._id,
      requestType: "RETURN",
      status: "ACCEPTED",
      items: [{ productId: prodId, variantId: varId, quantity: 1, reason: "WRONG_SIZE" }],
    });
    const retRes = makeMockRes();
    await getAdminReturns(
      { query: { page: "1", limit: "20" }, user: { id: admin._id.toString(), role: UserRole.SUPER_ADMIN } } as any,
      retRes,
      (e: any) => { if (e) throw e; }
    );
    assert.strictEqual(retRes.body?.data?.[0]?.orderNumber, "ORD-HO-RACE-1", "Return must include human orderNumber");
    assert.strictEqual(typeof retRes.body?.data?.[0]?.orderId, "string", "orderId must stay string");
    assert(!Number.isNaN(new Date(retRes.body?.data?.[0]?.createdAt).getTime()), "createdAt must be valid date");
    assert.strictEqual(retRes.body?.counts?.approved, 1, "ACCEPTED must be counted in approved");

    // 3. getDashboardStats returns matching todayOrders and todayOrdersList.length (excluding archived)
    await Order.create({
      userId: admin._id,
      orderNumber: "ORD-HO-ARCHIVED",
      items: [
        {
          productId: prodId,
          variantId: varId,
          productName: "Kurta",
          productImage: "/k.jpg",
          selectedColor: "Black",
          selectedSize: "M",
          quantity: 1,
          unitPrice: 500,
          lineTotal: 500,
          sku: "SKU-HO-2",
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
      subtotal: 500,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 500,
      status: "CONFIRMED",
      paymentStatus: "PAID",
      isArchived: true,
    });
    const dashRes = makeMockRes();
    await getDashboardMetrics(
      { user: { id: admin._id.toString(), role: UserRole.SUPER_ADMIN } } as any,
      dashRes
    );
    assert.strictEqual(dashRes.body?.data?.todayOrders, 1, "Archived order must be excluded from todayOrders");
    assert.strictEqual(
      dashRes.body?.data?.todayOrdersList?.length,
      dashRes.body?.data?.todayOrders,
      "todayOrdersList.length must match todayOrders KPI"
    );

    console.log("HANDOVER_CODE_TESTS_PASSED");
  } finally {
    await db.dropDatabase();
    await mongoose.disconnect();
  }
}

runHandoverTests().catch((err) => {
  console.error("HANDOVER_CODE_TESTS_FAILED:", err);
  process.exit(1);
});
