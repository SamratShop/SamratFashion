import mongoose, { Document, Schema } from "mongoose";

export const PHONE_OTP_PURPOSES = [
  "login",
  "register",
  "password_reset",
  "set_password",
  "phone_verify",
] as const;

export type PhoneOtpPurpose = (typeof PHONE_OTP_PURPOSES)[number];

/**
 * PhoneOtpToken Model
 *
 * 6-digit OTPs are stored ONLY as HMAC-SHA256 hashes (hashOtp) at rest.
 * Each token is bound to canonical phone, exact purpose, challengeId, and
 * (for existing-account operations) userId + expectedAccountState.
 */
export interface IPhoneOtpToken extends Document {
  userId?: mongoose.Types.ObjectId;
  challengeId: string;
  phone: string;
  purpose: PhoneOtpPurpose;
  expectedAccountState?: string;
  otp: string; // HMAC-SHA256 hashed 6-digit OTP
  failedAttempts: number; // Lockout after 5 failed attempts
  expiresAt: Date;
  usedAt?: Date;
  createdAt: Date;
}

const phoneOtpTokenSchema = new Schema<IPhoneOtpToken>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: false },
    challengeId: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    purpose: { type: String, enum: PHONE_OTP_PURPOSES, required: true },
    expectedAccountState: { type: String, required: false },
    otp: { type: String, required: true },
    failedAttempts: { type: Number, default: 0, required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    autoIndex: process.env.NODE_ENV !== "production",
  }
);

phoneOtpTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
phoneOtpTokenSchema.index({ phone: 1, purpose: 1, createdAt: -1 });
phoneOtpTokenSchema.index({ challengeId: 1 });
phoneOtpTokenSchema.index({ userId: 1 });

export const PhoneOtpToken = mongoose.model<IPhoneOtpToken>(
  "PhoneOtpToken",
  phoneOtpTokenSchema
);
