import mongoose, { Document, Schema } from "mongoose";

/**
 * Stores unverified phone-only registrations until WhatsApp OTP ownership is proven.
 * Prevents account pre-registration abuse and credential poisoning on User records.
 */
export interface IPendingPhoneRegistration extends Document {
  challengeId: string;
  name: string;
  phone: string;
  passwordHash?: string;
  expiresAt: Date;
  createdAt: Date;
}

const pendingPhoneRegistrationSchema = new Schema<IPendingPhoneRegistration>(
  {
    challengeId: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    passwordHash: { type: String, required: false },
    expiresAt: { type: Date, required: true },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    autoIndex: process.env.NODE_ENV !== "production",
  }
);

pendingPhoneRegistrationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
pendingPhoneRegistrationSchema.index({ phone: 1, createdAt: -1 });

export const PendingPhoneRegistration = mongoose.model<IPendingPhoneRegistration>(
  "PendingPhoneRegistration",
  pendingPhoneRegistrationSchema
);
