import mongoose, { Document, Schema } from "mongoose";

export enum UserRole {
  CUSTOMER = "CUSTOMER",
  ADMIN = "ADMIN",
  SUPER_ADMIN = "SUPER_ADMIN"
}

export enum UserStatus {
  ACTIVE = "ACTIVE",
  SUSPENDED = "SUSPENDED",
  DISABLED = "DISABLED"
}

export interface IUser extends Document {
  name: string;
  email?: string;
  pendingEmail?: string;
  phone?: string;
  passwordHash?: string;
  googleId?: string;
  authProvider?: "local" | "google";
  role: UserRole;
  status: UserStatus;
  emailVerified: boolean;
  phoneVerified: boolean;
  avatar?: string;
  customRoleId?: mongoose.Types.ObjectId | null;
  lastLoginAt?: Date;
  failedLoginAttempts?: number;
  lockedUntil?: Date;
  tokenVersion?: number;
  loyaltyPointsBalance: number;
  adminSeenAt?: {
    orders?: Date;
    returns?: Date;
    cancellations?: Date;
    failedPayments?: Date;
  };
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: false, unique: true, sparse: true, lowercase: true, trim: true },
    pendingEmail: { type: String, required: false, lowercase: true, trim: true },
    phone: { type: String, unique: true, sparse: true, trim: true },
    passwordHash: { type: String, required: false },
    googleId: { type: String, unique: true, sparse: true },
    authProvider: { type: String, enum: ["local", "google"], default: "local" },
    role: { type: String, enum: Object.values(UserRole), default: UserRole.CUSTOMER },
    status: { type: String, enum: Object.values(UserStatus), default: UserStatus.ACTIVE },
    emailVerified: { type: Boolean, default: false },
    phoneVerified: { type: Boolean, default: false },
    avatar: { type: String },
    customRoleId: { type: Schema.Types.ObjectId, ref: "Role", default: null },
    lastLoginAt: { type: Date },
    failedLoginAttempts: { type: Number, default: 0 },
    lockedUntil: { type: Date },
    tokenVersion: { type: Number, default: 0 },
    loyaltyPointsBalance: { type: Number, default: 0, min: 0 },
    adminSeenAt: {
      orders: { type: Date },
      returns: { type: Date },
      cancellations: { type: Date },
      failedPayments: { type: Date },
    },
  },
  {
    timestamps: true,
    autoIndex: process.env.NODE_ENV !== "production",
  }
);

// Indexes
userSchema.index({ role: 1 });
userSchema.index({ role: 1, createdAt: -1 });
userSchema.index({ status: 1 });
userSchema.index({ customRoleId: 1 });

export const User = mongoose.model<IUser>("User", userSchema);
