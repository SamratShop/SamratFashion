import mongoose, { Document, Schema } from "mongoose";

/**
 * Atomic per-(phone, purpose) resend cooldown lock to prevent concurrent OTP issuance
 * and duplicate WhatsApp billing charges.
 */
export interface IPhoneOtpCooldown extends Document {
  key: string;
  cooldownUntil: Date;
  expiresAt: Date;
}

const phoneOtpCooldownSchema = new Schema<IPhoneOtpCooldown>(
  {
    key: { type: String, required: true, unique: true, trim: true },
    cooldownUntil: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
  },
  {
    timestamps: false,
    autoIndex: process.env.NODE_ENV !== "production",
  }
);

phoneOtpCooldownSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const PhoneOtpCooldown = mongoose.model<IPhoneOtpCooldown>(
  "PhoneOtpCooldown",
  phoneOtpCooldownSchema
);
