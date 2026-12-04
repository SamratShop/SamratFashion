import mongoose, { Document, Schema } from "mongoose";

/**
 * PhoneOtpToken Model
 *
 * Mirrors EmailVerificationToken: 6-digit OTPs are stored ONLY as HMAC-SHA256
 * hashes (hashOtp) at rest, never plaintext. Enforces a 10-minute TTL via the
 * expiresAt index and locks out after 5 failed verification attempts.
 */
export interface IPhoneOtpToken extends Document {
  userId?: mongoose.Types.ObjectId;
  phone: string;
  otp: string; // HMAC-SHA256 hashed 6-digit OTP
  failedAttempts: number; // Lockout after 5 failed attempts
  expiresAt: Date;
  usedAt?: Date;
  createdAt: Date;
}

const phoneOtpTokenSchema = new Schema<IPhoneOtpToken>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: false },
    phone: { type: String, required: true, trim: true },
    otp: { type: String, required: true },
    failedAttempts: { type: Number, default: 0, required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

phoneOtpTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
phoneOtpTokenSchema.index({ phone: 1, createdAt: -1 });
phoneOtpTokenSchema.index({ userId: 1 });

export const PhoneOtpToken = mongoose.model<IPhoneOtpToken>(
  "PhoneOtpToken",
  phoneOtpTokenSchema
);
