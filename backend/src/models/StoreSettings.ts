import mongoose, { Document, Schema, Types } from 'mongoose';

/**
 * Singleton document holding storefront-wide configuration.
 * Values are stored in whole rupees, matching Order/Cart shipping amounts.
 */
export interface IStoreSettings extends Document {
  key: string;
  freeShippingThreshold: number;
  standardShippingFee: number;
  customerLoyaltyEarnPercent: number;
  defaultInfluencerRewardType: 'PERCENTAGE' | 'FIXED';
  defaultInfluencerRewardValue: number;
  orderNotificationEmails: string[];
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const storeSettingsSchema = new Schema<IStoreSettings>(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: 'default',
      immutable: true,
    },
    freeShippingThreshold: {
      type: Number,
      required: true,
      min: 0,
      default: 999,
    },
    standardShippingFee: {
      type: Number,
      required: true,
      min: 0,
      default: 100,
    },
    customerLoyaltyEarnPercent: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
      default: 5,
    },
    defaultInfluencerRewardType: {
      type: String,
      enum: ['PERCENTAGE', 'FIXED'],
      required: true,
      default: 'PERCENTAGE',
    },
    defaultInfluencerRewardValue: {
      type: Number,
      required: true,
      min: 0,
      default: 5,
      validate: {
        validator: function (this: any, value: number) {
          if (this?.defaultInfluencerRewardType === 'PERCENTAGE') {
            return value <= 100;
          }
          return true;
        },
        message: 'Influencer percentage reward cannot exceed 100%',
      },
    },
    orderNotificationEmails: {
      type: [String],
      default: [],
    },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export const StoreSettings = mongoose.model<IStoreSettings>('StoreSettings', storeSettingsSchema);
