import bcrypt from "bcryptjs";
import crypto from "crypto";
import mongoose from "mongoose";
import { User, IUser, UserRole, UserStatus } from "../models/User";
import { Session } from "../models/Session";
import { Order } from "../models/Order";
import { AuditLog } from "../models/AuditLog";
import { EmailVerificationToken } from "../models/EmailVerificationToken";
import { emailService } from "./emailService";
import { AppError } from "../utils/AppError";
import { normalizeIndianPhone, phoneLookupCandidates } from "../utils/phone";
import { checkPwnedPassword, passwordSchema } from "../utils/validation";
import { getJwtAccessSecret } from "../config/env";

export interface EmergencyRecoveryInput {
  userId?: string;
  verifiedPhone?: string;
  verifiedOrderNumber?: string;
  ownershipEvidence?: string;
  reason: string;
  newEmail?: string;
  newPassword?: string;
  actorId: string;
  actorRole: string;
}

export interface EmergencyRecoveryResult {
  userId: string;
  phone: string;
  email?: string;
  emailVerificationSent: boolean;
  passwordUpdated: boolean;
  sessionsRevoked: number;
  tokenVersion: number;
}

const sha256Hex = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
const hashOtp = (otp: string) =>
  crypto.createHmac("sha256", getJwtAccessSecret()).update(otp).digest("hex");

/**
 * Emergency recovery for phone-only / passwordless customer accounts when WhatsApp OTP
 * is unavailable or disabled. Never callable by public users and never operates on
 * privileged (ADMIN / SUPER_ADMIN) accounts.
 */
export async function emergencyRecoverPhoneOnlyAccount(
  input: EmergencyRecoveryInput
): Promise<EmergencyRecoveryResult> {
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 10) {
    throw new AppError("A detailed recovery reason (min 10 characters) is required.", 400, "VALIDATION_ERROR");
  }

  const hasUserId = Boolean(input.userId && input.userId.trim());
  const rawPhone = typeof input.verifiedPhone === "string" ? input.verifiedPhone.trim() : "";
  const canonicalPhone = rawPhone ? normalizeIndianPhone(rawPhone) : null;

  if (!hasUserId && !canonicalPhone) {
    throw new AppError(
      "Either an immutable userId or a valid 10-digit verified mobile number is required.",
      400,
      "VALIDATION_ERROR"
    );
  }
  if (rawPhone && !canonicalPhone) {
    throw new AppError("Invalid 10-digit Indian mobile number.", 400, "INVALID_PHONE");
  }

  let user: IUser | null = null;
  if (hasUserId) {
    if (!mongoose.Types.ObjectId.isValid(input.userId!.trim())) {
      throw new AppError("Invalid userId.", 400, "INVALID_ID");
    }
    user = await User.findById(input.userId!.trim());
  }

  if (canonicalPhone) {
    const phoneMatches = await User.find({
      phone: { $in: phoneLookupCandidates(canonicalPhone) },
    }).limit(2);
    if (phoneMatches.length > 1) {
      throw new AppError(
        "Duplicate accounts share this mobile number. Resolve duplicates before recovery.",
        409,
        "DUPLICATE_PHONE_ACCOUNT"
      );
    }
    const phoneUser = phoneMatches[0] || null;
    if (user && phoneUser && user._id.toString() !== phoneUser._id.toString()) {
      throw new AppError(
        "Provided userId and verifiedPhone do not belong to the same account.",
        400,
        "IDENTITY_MISMATCH"
      );
    }
    if (!user) {
      user = phoneUser;
    }
  }

  if (!user) {
    throw new AppError("Customer account not found.", 404, "NOT_FOUND");
  }

  if (user.role !== UserRole.CUSTOMER) {
    throw new AppError(
      "Emergency phone recovery is strictly restricted to customer accounts.",
      403,
      "PRIVILEGED_RECOVERY_FORBIDDEN"
    );
  }

  if (user.status !== UserStatus.ACTIVE) {
    throw new AppError("Account is not active.", 400, "ACCOUNT_INACTIVE");
  }

  const userCanonicalPhone = user.phone ? normalizeIndianPhone(user.phone) : null;
  if (!user.phoneVerified || !userCanonicalPhone) {
    throw new AppError(
      "Account does not have a verified mobile number eligible for phone recovery.",
      400,
      "PHONE_NOT_VERIFIED"
    );
  }

  // Also ensure no duplicate legacy phone accounts exist even when looked up by userId
  const dupCheck = await User.countDocuments({
    phone: { $in: phoneLookupCandidates(userCanonicalPhone) },
  });
  if (dupCheck > 1) {
    throw new AppError(
      "Duplicate accounts share this mobile number. Resolve duplicates before recovery.",
      409,
      "DUPLICATE_PHONE_ACCOUNT"
    );
  }

  // Strong ownership verification: verify order ownership if order exists/provided, else require detailed evidence
  const verifiedOrderNumber =
    typeof input.verifiedOrderNumber === "string" ? input.verifiedOrderNumber.trim() : "";
  const ownershipEvidence =
    typeof input.ownershipEvidence === "string" ? input.ownershipEvidence.trim() : "";

  if (verifiedOrderNumber) {
    const matchedOrder = await Order.findOne({
      userId: user._id,
      orderNumber: verifiedOrderNumber,
    })
      .select("_id")
      .lean();
    if (!matchedOrder) {
      throw new AppError(
        "Ownership verification failed: order number does not belong to this customer.",
        403,
        "OWNERSHIP_VERIFICATION_FAILED"
      );
    }
  } else if (ownershipEvidence.length < 10) {
    throw new AppError(
      "Strong ownership verification is required (verifiedOrderNumber or ownershipEvidence >= 10 chars).",
      400,
      "OWNERSHIP_VERIFICATION_REQUIRED"
    );
  }

  const cleanEmail =
    typeof input.newEmail === "string" && input.newEmail.trim()
      ? input.newEmail.trim().toLowerCase()
      : undefined;
  const rawNewPassword =
    typeof input.newPassword === "string" && input.newPassword.length > 0
      ? input.newPassword
      : undefined;

  if (!cleanEmail && !rawNewPassword) {
    throw new AppError(
      "Provide a recovery email address and/or a new password.",
      400,
      "VALIDATION_ERROR"
    );
  }

  if (cleanEmail) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new AppError("Please provide a valid email address.", 400, "INVALID_EMAIL");
    }
    const existingEmail = await User.findOne({
      email: cleanEmail,
      _id: { $ne: user._id },
    })
      .select("_id")
      .lean();
    if (existingEmail) {
      throw new AppError(
        "This email address is already linked to another account.",
        409,
        "EMAIL_ALREADY_EXISTS"
      );
    }
  }

  let newPasswordHash: string | undefined;
  if (rawNewPassword) {
    const parsedPw = passwordSchema.safeParse(rawNewPassword);
    if (!parsedPw.success) {
      throw new AppError(
        parsedPw.error.issues[0]?.message || "Invalid password.",
        400,
        "VALIDATION_ERROR"
      );
    }
    if (await checkPwnedPassword(rawNewPassword)) {
      throw new AppError(
        "This password has appeared in a known data breach. Please choose a more secure password.",
        400,
        "COMPROMISED_PASSWORD"
      );
    }
    const salt = await bcrypt.genSalt(12);
    newPasswordHash = await bcrypt.hash(rawNewPassword, salt);
  }

  const setFields: Record<string, unknown> = {
    failedLoginAttempts: 0,
  };
  if (cleanEmail) {
    setFields.email = cleanEmail;
    setFields.emailVerified = false;
  }
  if (newPasswordHash) {
    setFields.passwordHash = newPasswordHash;
  }

  const updatedUser = await User.findOneAndUpdate(
    {
      _id: user._id,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      phoneVerified: true,
      tokenVersion: user.tokenVersion ?? 0,
    },
    {
      $set: setFields,
      $unset: { lockedUntil: 1 },
      $inc: { tokenVersion: 1 },
    },
    { returnDocument: "after" }
  );

  if (!updatedUser) {
    throw new AppError(
      "Account state changed concurrently during recovery. Please retry.",
      409,
      "CONCURRENT_STATE_CHANGE"
    );
  }

  const sessionRevokeRes = await Session.updateMany(
    { userId: updatedUser._id, revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date() } }
  );

  let emailVerificationSent = false;
  if (cleanEmail) {
    const otp = crypto.randomInt(100000, 1000000).toString();
    const verificationToken = crypto.randomBytes(32).toString("hex");
    await EmailVerificationToken.deleteMany({ userId: updatedUser._id });
    await EmailVerificationToken.create({
      userId: updatedUser._id,
      email: cleanEmail,
      otp: hashOtp(otp),
      token: sha256Hex(verificationToken),
      failedAttempts: 0,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });
    await emailService.sendVerificationEmail(
      cleanEmail,
      otp,
      verificationToken,
      updatedUser._id.toString(),
      updatedUser.name
    );
    emailVerificationSent = true;
  }

  await AuditLog.create({
    actorId: mongoose.Types.ObjectId.isValid(input.actorId)
      ? new mongoose.Types.ObjectId(input.actorId)
      : updatedUser._id,
    actorRole: input.actorRole,
    action: "EMERGENCY_PHONE_ACCOUNT_RECOVERY",
    entityType: "USER",
    entityId: updatedUser._id,
    metadata: {
      reason,
      verifiedPhoneLast4: userCanonicalPhone.slice(-4),
      verifiedOrderNumber: verifiedOrderNumber || undefined,
      ownershipEvidenceProvided: Boolean(ownershipEvidence),
      emailLinked: Boolean(cleanEmail),
      passwordReset: Boolean(newPasswordHash),
      sessionsRevoked: sessionRevokeRes.modifiedCount || 0,
      newTokenVersion: updatedUser.tokenVersion || 0,
    },
  });

  return {
    userId: updatedUser._id.toString(),
    phone: userCanonicalPhone,
    email: updatedUser.email,
    emailVerificationSent,
    passwordUpdated: Boolean(newPasswordHash),
    sessionsRevoked: sessionRevokeRes.modifiedCount || 0,
    tokenVersion: updatedUser.tokenVersion || 0,
  };
}
