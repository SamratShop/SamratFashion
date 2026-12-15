import mongoose, { Document, Schema } from "mongoose";

export enum LoyaltyTransactionType {
  EARN = "EARN",
  REDEEM = "REDEEM",
  REVERSAL = "REVERSAL",
}

export enum LoyaltyTransactionSource {
  ORDER_PURCHASE = "ORDER_PURCHASE",
  INFLUENCER_COMMISSION = "INFLUENCER_COMMISSION",
  CHECKOUT_REDEMPTION = "CHECKOUT_REDEMPTION",
  ORDER_CANCELLATION = "ORDER_CANCELLATION",
  RETURN_CLAWBACK = "RETURN_CLAWBACK",
}

export enum LoyaltyTransactionStatus {
  PENDING = "PENDING",
  CREDITED = "CREDITED",
  REVERSED = "REVERSED",
}

export interface ILoyaltyTransaction extends Document {
  userId: mongoose.Types.ObjectId;
  orderId?: mongoose.Types.ObjectId;
  couponId?: mongoose.Types.ObjectId;
  type: LoyaltyTransactionType;
  source: LoyaltyTransactionSource;
  points: number; // Signed whole integer (1 point = ₹1)
  balanceAfter: number;
  status: LoyaltyTransactionStatus;
  reason: string;
  appliedOperationKeys?: string[];
  createdAt: Date;
  updatedAt: Date;
}

const loyaltyTransactionSchema = new Schema<ILoyaltyTransaction>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    orderId: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      required: false,
      index: true,
    },
    couponId: {
      type: Schema.Types.ObjectId,
      ref: "Coupon",
      required: false,
      index: true,
    },
    type: {
      type: String,
      enum: Object.values(LoyaltyTransactionType),
      required: true,
    },
    source: {
      type: String,
      enum: Object.values(LoyaltyTransactionSource),
      required: true,
    },
    points: {
      type: Number,
      required: true,
      validate: {
        validator: Number.isInteger,
        message: "Loyalty points must be whole numbers",
      },
    },
    balanceAfter: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "Balance after must be a whole number",
      },
    },
    status: {
      type: String,
      enum: Object.values(LoyaltyTransactionStatus),
      required: true,
      default: LoyaltyTransactionStatus.CREDITED,
    },
    reason: {
      type: String,
      required: true,
      trim: true,
    },
    appliedOperationKeys: {
      type: [String],
      default: [],
    },
  },
  { timestamps: true }
);

loyaltyTransactionSchema.index({ userId: 1, createdAt: -1 });
loyaltyTransactionSchema.index(
  { orderId: 1, userId: 1, type: 1, source: 1 },
  {
    unique: true,
    partialFilterExpression: { orderId: { $exists: true } },
    name: "loyalty_order_user_type_source_unique",
  }
);

export const LoyaltyTransaction = mongoose.model<ILoyaltyTransaction>(
  "LoyaltyTransaction",
  loyaltyTransactionSchema
);
