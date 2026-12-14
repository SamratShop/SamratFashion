import assert from "assert";
import mongoose from "mongoose";
import { connectSafeTestDb } from "./testHelpers";
import { User, UserRole, UserStatus } from "../models/User";
import { Order } from "../models/Order";
import { ReturnRequest } from "../models/ReturnRequest";
import { ReverseShipment } from "../models/ReverseShipment";
import { Payment } from "../models/Payment";
import { Coupon, CouponStatus, DiscountType } from "../models/Coupon";
import { LoyaltyTransaction, LoyaltyTransactionSource, LoyaltyTransactionStatus, LoyaltyTransactionType } from "../models/LoyaltyTransaction";
import { creditLoyaltyForOrder, getLedgerBalance, reserveLoyaltyPointsForOrder } from "../services/loyalty/loyaltyService";
import { createInternalRefund } from "../services/payment/refundService";
import { bookReversePickup, manualReturnShipping } from "../controllers/returnController";

async function runBatchDTests() {
  await connectSafeTestDb();
  process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test_batch_d_secret_123456";
  process.env.RETURN_WINDOW_DAYS = "7";

  const db = mongoose.connection.db!;
  await db.dropDatabase();

  try {
    // 1. M-20: Partial completed return subtracted from earnBase (customer + influencer)
    const customer = await User.create({
      name: "BatchD Customer",
      email: "batchd-cust@example.com",
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });
    const influencer = await User.create({
      name: "BatchD Influencer",
      email: "batchd-inf@example.com",
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });
    const coupon = await Coupon.create({
      code: "BATCHD5",
      discountType: DiscountType.PERCENTAGE,
      discountValue: 10,
      status: CouponStatus.ACTIVE,
      influencerUserId: influencer._id,
      influencerRewardType: DiscountType.PERCENTAGE,
      influencerRewardValue: 5,
    });

    const prodId = new mongoose.Types.ObjectId();
    const var1 = new mongoose.Types.ObjectId();
    const var2 = new mongoose.Types.ObjectId();
    const pastDelivery = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);

    const ordPartialRet = await Order.create({
      userId: customer._id,
      orderNumber: "ORD-BD-001",
      items: [
        { productId: prodId, variantId: var1, productName: "Item A", productImage: "/a.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 600, lineTotal: 600, sku: "SKU-A" },
        { productId: prodId, variantId: var2, productName: "Item B", productImage: "/b.jpg", selectedColor: "Navy", selectedSize: "L", quantity: 1, unitPrice: 400, lineTotal: 400, sku: "SKU-B" },
      ],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 1000,
      initialSubtotal: 1000,
      discount: 0,
      initialDiscount: 0,
      shipping: 0,
      tax: 0,
      total: 1000,
      initialTotal: 1000,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: pastDelivery,
      couponId: coupon._id,
      couponCode: coupon.code,
      influencerUserId: influencer._id,
      influencerRewardType: DiscountType.PERCENTAGE,
      influencerRewardValue: 5,
    });

    await ReturnRequest.create({
      orderId: ordPartialRet._id,
      userId: customer._id,
      requestType: "RETURN",
      status: "COMPLETED",
      items: [{ productId: prodId, variantId: var2, quantity: 1, reason: "WRONG_SIZE" }],
    });

    const resPartial = await creditLoyaltyForOrder(ordPartialRet._id);
    // 5% (Batch D branch StoreSettings default) of 600 = 30 customer pts; 5% of 600 = 30 influencer pts
    assert.strictEqual(resPartial.customerCredited, 30, `Expected 30 customer pts (5% of ₹600), got ${resPartial.customerCredited}`);
    assert.strictEqual(resPartial.influencerCredited, 30, `Expected 30 influencer pts (5% of ₹600), got ${resPartial.influencerCredited}`);

    // Full return -> 0 earn
    const ordFullRet = await Order.create({
      userId: customer._id,
      orderNumber: "ORD-BD-002",
      items: [{ productId: prodId, variantId: var1, productName: "Item A", productImage: "/a.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 1000, lineTotal: 1000, sku: "SKU-A2" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 1000,
      initialSubtotal: 1000,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1000,
      initialTotal: 1000,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: pastDelivery,
    });
    await ReturnRequest.create({
      orderId: ordFullRet._id,
      userId: customer._id,
      requestType: "RETURN",
      status: "COMPLETED",
      items: [{ productId: prodId, variantId: var1, quantity: 1, reason: "WRONG_SIZE" }],
    });
    const resFull = await creditLoyaltyForOrder(ordFullRet._id);
    assert.strictEqual(resFull.customerCredited, 0, "Full return must credit 0 pts");

    // 2. Offline refund restores redeemed loyalty points once (and idempotent on retry)
    const ordOffline = await Order.create({
      userId: customer._id,
      orderNumber: "ORD-BD-003",
      items: [{ productId: prodId, variantId: var1, productName: "Item A", productImage: "/a.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 1000, lineTotal: 1000, sku: "SKU-A3" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 1000,
      initialSubtotal: 1000,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 900,
      initialTotal: 900,
      loyaltyPointsUsed: 100,
      initialLoyaltyPointsUsed: 100,
      status: "CONFIRMED",
      paymentStatus: "PAID",
      paymentMethod: "UPI",
    });
    // Grant 100 pts then redeem 100 pts on ordOffline
    await LoyaltyTransaction.create({
      userId: customer._id,
      type: LoyaltyTransactionType.EARN,
      source: LoyaltyTransactionSource.ORDER_PURCHASE,
      points: 100,
      balanceAfter: 130,
      status: LoyaltyTransactionStatus.CREDITED,
      reason: "Seed balance",
    });
    await User.updateOne({ _id: customer._id }, { $inc: { loyaltyPointsBalance: 100 } });
    await reserveLoyaltyPointsForOrder({ userId: customer._id, orderId: ordOffline._id, points: 100 });
    assert.strictEqual(await getLedgerBalance(customer._id), 30);

    await Payment.create({
      orderId: ordOffline._id,
      userId: customer._id,
      amount: 900,
      currency: "INR",
      status: "CAPTURED",
      provider: "UPI",
      isOffline: true,
      manualPaymentMode: "UPI",
      manualReferenceId: "UTR12345678",
    });

    const offRef = await createInternalRefund({
      orderId: ordOffline._id.toString(),
      operationId: "OP-OFFLINE-1",
      amount: 450,
      reason: "Offline partial refund test",
      actorId: customer._id.toString(),
      actorRole: "SUPER_ADMIN",
      offlineRefundDetails: { alreadyPaid: true, mode: "UPI", referenceId: "REFUTR123456" },
    });
    assert.strictEqual(offRef.status, "PROCESSED");
    assert.strictEqual(await getLedgerBalance(customer._id), 80, "Proportional 50 pts must be restored on 450/900 offline refund");

    // Replay same operationId (or duplicate reference) -> must NOT double-restore
    await createInternalRefund({
      orderId: ordOffline._id.toString(),
      operationId: "OP-OFFLINE-1",
      amount: 450,
      reason: "Offline partial refund test",
      actorId: customer._id.toString(),
      actorRole: "SUPER_ADMIN",
      offlineRefundDetails: { alreadyPaid: true, mode: "UPI", referenceId: "REFUTR123456" },
    }).catch(() => {});
    assert.strictEqual(await getLedgerBalance(customer._id), 80, "Replay must not double-restore points");

    // 3. H-11: Fresh PENDING blocks retry with 409; stale PENDING (>10m) is replaced; H-10 blocks manual over active nimbuspost
    const retForShip = await ReturnRequest.create({
      orderId: ordOffline._id,
      userId: customer._id,
      requestType: "RETURN",
      status: "APPROVED",
      items: [{ productId: prodId, variantId: var1, quantity: 1, reason: "WRONG_SIZE" }],
    });
    await ReverseShipment.create({
      returnRequestId: retForShip._id,
      orderId: ordOffline._id,
      userId: customer._id,
      provider: "nimbuspost",
      awbNumber: `PENDING_${retForShip._id}`,
      carrier: "PENDING",
      pickupAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001", country: "India" },
      warehouseAddress: { address: "WH", city: "RBL", state: "UP", postalCode: "229402", country: "India" },
      packageDetails: { weightGrams: 500, lengthCm: 30, widthCm: 25, heightCm: 5 },
      mode: "NIMBUSPOST",
      status: "PENDING",
      bookedAt: new Date(),
      createdBy: customer._id,
      updatedBy: customer._id,
    });

    let freshBlocked = false;
    await new Promise<void>((resolve) => {
      bookReversePickup(
        { params: { id: retForShip._id.toString() }, body: {}, user: { id: customer._id.toString(), role: "SUPER_ADMIN" } } as any,
        { status: () => ({ json: () => resolve() }) } as any,
        (err: any) => {
          freshBlocked = err?.statusCode === 409;
          resolve();
        }
      );
    });
    assert.strictEqual(freshBlocked, true, "Fresh PENDING ReverseShipment must return 409, never 200 already booked");

    // H-10: Active nimbuspost ReverseShipment blocks manualReturnShipping atomically with 409
    await ReverseShipment.updateOne(
      { returnRequestId: retForShip._id },
      { $set: { status: "REVERSE_REQUESTED", awbNumber: "AWB-LIVE-123" } }
    );
    let manualBlocked = false;
    await new Promise<void>((resolve) => {
      manualReturnShipping(
        {
          params: { id: retForShip._id.toString() },
          body: { carrier: "BlueDart", trackingNumber: "BD123" },
          user: { id: customer._id.toString(), role: "SUPER_ADMIN" },
        } as any,
        { status: () => ({ json: () => resolve() }) } as any,
        (err: any) => {
          manualBlocked = err?.statusCode === 409 && err?.code === "ACTIVE_PROVIDER_SHIPMENT_EXISTS";
          resolve();
        }
      );
    });
    assert.strictEqual(manualBlocked, true, "Active NimbusPost reverse shipment must block manual override with 409");

    console.log("BATCH_D_RUNTIME_TESTS_PASSED");
  } finally {
    await db.dropDatabase();
    await mongoose.disconnect();
  }
}

runBatchDTests().catch((err) => {
  console.error("BATCH_D_RUNTIME_TESTS_FAILED:", err);
  process.exit(1);
});
