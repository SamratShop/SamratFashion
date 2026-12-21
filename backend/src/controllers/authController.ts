import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import mongoose from "mongoose";
import { User, IUser, UserRole, UserStatus } from "../models/User";
import { Session } from "../models/Session";
import { EmailVerificationToken } from "../models/EmailVerificationToken";
import { PasswordResetToken } from "../models/PasswordResetToken";
import { PhoneOtpToken, PhoneOtpPurpose } from "../models/PhoneOtpToken";
import { PendingPhoneRegistration } from "../models/PendingPhoneRegistration";
import { PhoneOtpCooldown } from "../models/PhoneOtpCooldown";
import { emailService } from "../services/emailService";
import { otpService } from "../services/otpProvider";
import { AppError } from "../utils/AppError";
import { getJwtAccessSecret } from "../config/env";
import { isWhatsAppOtpEnabled } from "../config/features";
import { normalizeIndianPhone, phoneLookupCandidates } from "../utils/phone";
import {
  registerSchema,
  loginSchema,
  verifyEmailSchema,
  resendVerificationSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  googleAuthSchema,
  sendPhoneOtpSchema,
  verifyPhoneOtpSchema,
  enrollPhoneSendOtpSchema,
  enrollPhoneVerifyOtpSchema,
  setPasswordSendOtpSchema,
  loginOtpSchema,
  phoneResetPasswordSchema,
  setPasswordSchema,
  checkPwnedPassword,
} from "../utils/validation";
import { OAuth2Client } from "google-auth-library";
import { isStrictProductionOrStaging } from "../config/env";

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

const ACCESS_TOKEN_EXPIRES_IN = "24h";
const REFRESH_TOKEN_EXPIRES_IN_DAYS = 30;

const isProd = isStrictProductionOrStaging();

/**
 * Mock authentication is a development-only convenience. It requires BOTH a
 * non-production environment and an explicit opt-in flag; ALLOW_EMAIL_MOCK can
 * never enable it. Production startup rejects either flag (config/env.ts).
 */
const isMockAuthAllowed = (): boolean =>
  !isStrictProductionOrStaging() && process.env.ALLOW_AUTH_MOCK === "true";

/**
 * Local password-reset links may be echoed back only in development/test with
 * an explicit email-mock opt-in. They are never returned in production.
 */
const isMockEmailAllowed = (): boolean =>
  !isStrictProductionOrStaging() && process.env.ALLOW_EMAIL_MOCK === "true";

export const accessTokenCookieOptions = {
  httpOnly: true,
  secure: isProd,
  sameSite: "lax" as const,
  path: "/",
  maxAge: 24 * 60 * 60 * 1000, // 24 hours
};

export const refreshTokenCookieOptions = {
  httpOnly: true,
  secure: isProd,
  sameSite: "lax" as const,
  path: "/",
  maxAge: REFRESH_TOKEN_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000,
};

export const clearCookieOptions = {
  httpOnly: true,
  secure: isProd,
  sameSite: "lax" as const,
  path: "/",
};

// Precomputed bcrypt hash used to equalize login timing for unknown emails so an
// attacker cannot enumerate registered accounts by response latency.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 12);

export const sha256Hex = (value: string) => crypto.createHash("sha256").update(value).digest("hex");

// N-M1: Peppered HMAC-SHA256 for 6-digit OTPs so DB leaks cannot be offline-brute-forced
export const hashOtp = (otp: string): string =>
  crypto.createHmac("sha256", getJwtAccessSecret()).update(otp).digest("hex");

const generateTokens = (
  userId: string,
  role: string,
  tokenVersion = 0,
  authTime = Math.floor(Date.now() / 1000)
) => {
  const accessToken = jwt.sign(
    { sub: userId, role, tokenVersion, authTime },
    getJwtAccessSecret(),
    { expiresIn: ACCESS_TOKEN_EXPIRES_IN }
  );
  const refreshToken = crypto.randomBytes(40).toString("hex");
  return { accessToken, refreshToken };
};

const createRefreshSession = async (
  userId: mongoose.Types.ObjectId | string,
  refreshToken: string,
  familyId: string | undefined,
  req: Request,
  tokenVersion = 0,
  authTime = Math.floor(Date.now() / 1000)
) => {
  const refreshTokenHash = await bcrypt.hash(refreshToken, 10);
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000);

  return Session.create({
    userId: userId as mongoose.Types.ObjectId,
    refreshTokenHash,
    tokenHash: sha256Hex(refreshToken),
    familyId,
    tokenVersion,
    authTime,
    expiresAt,
    lastUsedAt: new Date(),
    userAgent: req.headers["user-agent"],
    ip: req.ip,
  });
};

export const getAuthFeatures = (_req: Request, res: Response) => {
  res.status(200).json({
    success: true,
    data: {
      whatsappOtpEnabled: isWhatsAppOtpEnabled(),
    },
  });
};

const findUniqueUserByPhone = async (canonicalPhone: string): Promise<IUser | null> => {
  const matches = await User.find({
    phone: { $in: phoneLookupCandidates(canonicalPhone) },
  }).limit(2);
  if (matches.length > 1) {
    throw new AppError(
      "Multiple accounts are associated with this mobile number. Please contact support.",
      409,
      "DUPLICATE_PHONE_ACCOUNT"
    );
  }
  return matches[0] || null;
};

export const register = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validatedData = registerSchema.parse(req.body);
    const normalizedEmail = validatedData.email
      ? validatedData.email.trim().toLowerCase()
      : undefined;
    const normalizedPhone = validatedData.phone
      ? normalizeIndianPhone(validatedData.phone) || undefined
      : undefined;

    if ((!normalizedEmail || !validatedData.password) && !isWhatsAppOtpEnabled()) {
      return next(
        new AppError(
          "Email and password are required when WhatsApp OTP registration is disabled.",
          400,
          "WHATSAPP_OTP_DISABLED"
        )
      );
    }

    // N-M7: Check against breached passwords (only when a password is provided)
    if (validatedData.password && (await checkPwnedPassword(validatedData.password))) {
      return next(
        new AppError(
          "This password has appeared in a known data breach. Please choose a more secure password.",
          400,
          "COMPROMISED_PASSWORD"
        )
      );
    }

    const orClauses = [
      ...(normalizedEmail ? [{ email: normalizedEmail }] : []),
      ...(normalizedPhone ? [{ phone: { $in: phoneLookupCandidates(normalizedPhone) } }] : []),
    ];
    const existingUser = orClauses.length > 0 ? await User.findOne({ $or: orClauses }) : null;

    if (existingUser) {
      // N-M3 / M-A2: Perform dummy hash work so duplicate registration timing matches new-account creation
      await bcrypt.hash(validatedData.password || "dummy-password-for-timing-equalization", 12);
      const dummyChallengeId = !normalizedEmail && normalizedPhone ? crypto.randomBytes(24).toString("hex") : undefined;
      return res.status(201).json({
        success: true,
        message: normalizedEmail
          ? "Registration successful. Please verify your email with the code sent to your inbox."
          : "Please verify your mobile number via WhatsApp OTP to complete registration.",
        data: {
          requiresVerification: Boolean(normalizedEmail),
          requiresPhoneVerification: Boolean(!normalizedEmail && normalizedPhone),
          ...(dummyChallengeId ? { challengeId: dummyChallengeId } : {}),
        },
      });
    }

    let passwordHash: string | undefined;
    if (validatedData.password) {
      const salt = await bcrypt.genSalt(12);
      passwordHash = await bcrypt.hash(validatedData.password, salt);
    }

    // Phone-only registration: store as PendingPhoneRegistration until WhatsApp OTP ownership is proven
    if (!normalizedEmail && normalizedPhone) {
      const challengeId = crypto.randomBytes(24).toString("hex");
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes
      await PendingPhoneRegistration.deleteMany({ phone: normalizedPhone });
      await PendingPhoneRegistration.create({
        challengeId,
        name: validatedData.name,
        phone: normalizedPhone,
        ...(passwordHash ? { passwordHash } : {}),
        expiresAt,
      });

      return res.status(201).json({
        success: true,
        message: "Please verify your mobile number via WhatsApp OTP to complete registration.",
        data: {
          requiresVerification: false,
          requiresPhoneVerification: true,
          challengeId,
        },
      });
    }

    const newUser = await User.create({
      name: validatedData.name,
      email: normalizedEmail,
      phone: normalizedPhone,
      ...(passwordHash ? { passwordHash } : {}),
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: false,
      phoneVerified: false,
      failedLoginAttempts: 0,
      tokenVersion: 0,
    });

    if (normalizedEmail) {
      // Generate 6-digit OTP and direct token for email verification
      const otp = crypto.randomInt(100000, 1000000).toString();
      const verificationToken = crypto.randomBytes(32).toString("hex");
      const verificationExpiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

      // N-M1: Store HMAC-SHA256(otp) and sha256(token) at rest with failed-attempts counter
      await EmailVerificationToken.create({
        userId: newUser._id,
        email: normalizedEmail,
        otp: hashOtp(otp),
        token: sha256Hex(verificationToken),
        failedAttempts: 0,
        expiresAt: verificationExpiresAt,
      });

      await emailService.sendVerificationEmail(
        normalizedEmail,
        otp,
        verificationToken,
        newUser._id.toString(),
        newUser.name
      );
    }

    // N-M9 & N-H2: Do not issue cookies or return accessToken before verification
    res.status(201).json({
      success: true,
      message: normalizedEmail
        ? "Registration successful. Please verify your email with the code sent to your inbox."
        : "Registration successful. Please verify your mobile number via WhatsApp OTP.",
      data: {
        requiresVerification: Boolean(normalizedEmail),
        requiresPhoneVerification: Boolean(!normalizedEmail && normalizedPhone),
      },
    });
  } catch (error) {
    next(error);
  }
};

const issueLoginSession = async (
  user: IUser,
  req: Request,
  res: Response,
  extraData?: Record<string, unknown>
) => {
  // Reset lockout counters on successful credentials
  user.failedLoginAttempts = 0;
  user.lockedUntil = undefined;
  user.lastLoginAt = new Date();
  await user.save();

  const currentTokenVersion = user.tokenVersion || 0;
  const { accessToken, refreshToken } = generateTokens(user._id.toString(), user.role, currentTokenVersion);
  const familyId = crypto.randomBytes(16).toString("hex");
  await createRefreshSession(user._id, refreshToken, familyId, req, currentTokenVersion);

  res.cookie("accessToken", accessToken, accessTokenCookieOptions);
  res.cookie("refreshToken", refreshToken, refreshTokenCookieOptions);

  // N-H2: Do not return accessToken in body — rely solely on httpOnly cookies
  res.status(200).json({
    success: true,
    data: {
      ...(extraData || {}),
      user: {
        id: user._id,
        name: user.name,
        email: user.email || "",
        phone: user.phone || "",
        role: user.role,
        emailVerified: user.emailVerified,
        phoneVerified: user.phoneVerified,
        hasPassword: Boolean(user.passwordHash),
      },
    },
  });
};

export const login = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validatedData = loginSchema.parse(req.body);
    const rawIdentifier = (validatedData.identifier ?? validatedData.email ?? "").trim();

    let user: IUser | null = await User.findOne({ email: rawIdentifier.toLowerCase() });
    let matchedByPhone = false;

    if (!user && isWhatsAppOtpEnabled()) {
      const canonicalPhone = normalizeIndianPhone(rawIdentifier);
      if (canonicalPhone) {
        user = await findUniqueUserByPhone(canonicalPhone);
        matchedByPhone = Boolean(user);
      }
    }

    // N-H3: Check persistent account lockout without leaking account existence
    if (user && user.lockedUntil) {
      if (new Date(user.lockedUntil) > new Date()) {
        return next(
          new AppError(
            "Invalid email/phone or password",
            401,
            "INVALID_CREDENTIALS"
          )
        );
      }
      // Lockout has expired: decay/reset failedLoginAttempts so one stale wrong attempt does not re-lock
      await User.updateOne(
        { _id: user._id },
        { $set: { failedLoginAttempts: 0 }, $unset: { lockedUntil: 1 } }
      );
      user.failedLoginAttempts = 0;
      user.lockedUntil = undefined;
    }

    // Equalize execution time between existing and non-existing accounts:
    // always perform a real bcrypt compare against a precomputed cost-12 hash
    // so an external observer cannot enumerate valid accounts via response timing.
    const hashToCompare = user?.passwordHash || DUMMY_PASSWORD_HASH;
    const isPasswordValid = await bcrypt.compare(validatedData.password, hashToCompare);

    // Phone password login is permitted ONLY if phoneVerified is true
    if (matchedByPhone && user && !user.phoneVerified) {
      return next(new AppError("Invalid email/phone or password", 401, "INVALID_CREDENTIALS"));
    }

    // Guiding message for passwordless phone-OTP accounts (never leak for Google-only, unverified, or disabled flag)
    if (
      isWhatsAppOtpEnabled() &&
      user &&
      user.status === UserStatus.ACTIVE &&
      user.role === UserRole.CUSTOMER &&
      user.authProvider !== "google" &&
      user.phoneVerified === true &&
      !user.passwordHash
    ) {
      return next(
        new AppError(
          "No password is set on this account. Please sign in with WhatsApp OTP.",
          401,
          "PASSWORD_NOT_SET"
        )
      );
    }

    if (!user || !user.passwordHash || !isPasswordValid) {
      if (user) {
        const updatedUser = await User.findOneAndUpdate(
          { _id: user._id },
          { $inc: { failedLoginAttempts: 1 } },
          { returnDocument: "after" }
        );
        if (updatedUser && (updatedUser.failedLoginAttempts || 0) >= 5) {
          const lockDurationMs = (updatedUser.failedLoginAttempts || 0) >= 10 ? 60 * 60 * 1000 : 30 * 60 * 1000;
          await User.updateOne(
            { _id: user._id },
            { $set: { lockedUntil: new Date(Date.now() + lockDurationMs) } }
          );
        }
      }
      return next(new AppError("Invalid email/phone or password", 401, "INVALID_CREDENTIALS"));
    }

    // N-M3: Uniform response for non-active statuses to prevent account enumeration
    if (user.status !== UserStatus.ACTIVE) {
      return next(new AppError("Invalid email/phone or password", 401, "INVALID_CREDENTIALS"));
    }

    await issueLoginSession(user, req, res);
  } catch (error) {
    next(error);
  }
};

/**
 * N-M8: /24 subnet comparison for refresh token IP binding.
 *
 * Rule:
 * - IPv4: Compares the first 3 octets (/24 prefix, e.g. 203.0.113.x vs 203.0.113.y).
 *   Legitimate mobile-network IP changes (e.g. carrier NAT reallocations or cell tower handoffs
 *   within the same /24 pool) will succeed. Cross-network token theft (different /24 or network)
 *   revokes the entire session family and forces re-login.
 * - IPv6: Compares the first 3 segments (/48 prefix) to accommodate standard dynamic end-user allocations.
 * - IPv4-mapped IPv6 (::ffff:a.b.c.d) is normalized to standard IPv4.
 * - IPv4 vs IPv6 family mismatch is treated as a gross network mismatch (returns false).
 * - If either stored or incoming IP is empty, returns true (does not penalize missing network headers).
 */
export function isSameSubnet(storedIp: string, incomingIp: string): boolean {
  if (!storedIp || !incomingIp) return true;

  const cleanStored = storedIp.replace(/^::ffff:/i, "").trim().toLowerCase();
  const cleanIncoming = incomingIp.replace(/^::ffff:/i, "").trim().toLowerCase();

  if (cleanStored === cleanIncoming) return true;

  // Normalize loopback across IPv4 and IPv6 families (127.0.0.1, ::1, localhost)
  const isStoredLoopback =
    cleanStored === "127.0.0.1" ||
    cleanStored === "::1" ||
    cleanStored === "localhost" ||
    cleanStored === "0:0:0:0:0:0:0:1";
  const isIncomingLoopback =
    cleanIncoming === "127.0.0.1" ||
    cleanIncoming === "::1" ||
    cleanIncoming === "localhost" ||
    cleanIncoming === "0:0:0:0:0:0:0:1";

  if (isStoredLoopback && isIncomingLoopback) {
    return true;
  }

  const isStoredV4 = cleanStored.includes(".");
  const isIncomingV4 = cleanIncoming.includes(".");

  if (isStoredV4 !== isIncomingV4) {
    return false;
  }

  if (isStoredV4) {
    const p1 = cleanStored.split(".");
    const p2 = cleanIncoming.split(".");
    if (p1.length === 4 && p2.length === 4) {
      return p1[0] === p2[0] && p1[1] === p2[1] && p1[2] === p2[2];
    }
    return cleanStored === cleanIncoming;
  }

  const b1 = cleanStored.split(":");
  const b2 = cleanIncoming.split(":");
  if (b1.length >= 3 && b2.length >= 3) {
    return b1[0] === b2[0] && b1[1] === b2[1] && b1[2] === b2[2];
  }

  return cleanStored === cleanIncoming;
}

const findSessionByToken = async (refreshToken: string): Promise<any | null> => {
  const tokenHash = sha256Hex(refreshToken);
  const session = await Session.findOne({
    tokenHash,
    expiresAt: { $gt: new Date() },
  });
  if (!session) return null;
  // N-L7: Verify stored bcrypt hash alongside sha256 lookup
  if (session.refreshTokenHash) {
    const isMatch = await bcrypt.compare(refreshToken, session.refreshTokenHash);
    if (!isMatch) return null;
  }
  return session;
};

export const refresh = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { refreshToken } = req.cookies;
    if (!refreshToken) {
      return next(new AppError("Not authenticated", 401, "UNAUTHORIZED"));
    }

    const session = await findSessionByToken(refreshToken);

    if (!session) {
      res.clearCookie("accessToken", clearCookieOptions);
      res.clearCookie("refreshToken", clearCookieOptions);
      return next(new AppError("Session expired or invalid", 401, "SESSION_EXPIRED"));
    }

    // N-H1: Immediate reuse attack detection.
    // If an already-revoked token is presented, revoke the entire family immediately and issue nothing.
    if (session.revokedAt) {
      if (session.familyId) {
        await Session.updateMany(
          { familyId: session.familyId, revokedAt: { $exists: false } },
          { $set: { revokedAt: new Date() } }
        );
      }
      res.clearCookie("accessToken", clearCookieOptions);
      res.clearCookie("refreshToken", clearCookieOptions);
      return next(new AppError("Session expired or invalid", 401, "SESSION_EXPIRED"));
    }

    // N-M8: User-Agent binding check
    const incomingUa = req.headers["user-agent"] || "";
    const storedUa = session.userAgent || "";
    if (storedUa && incomingUa) {
      const isStoredMobile = /mobile|android|iphone|ipad/i.test(storedUa);
      const isIncomingMobile = /mobile|android|iphone|ipad/i.test(incomingUa);
      if (isStoredMobile !== isIncomingMobile) {
        if (session.familyId) {
          await Session.updateMany(
            { familyId: session.familyId, revokedAt: { $exists: false } },
            { $set: { revokedAt: new Date() } }
          );
        }
        res.clearCookie("accessToken", clearCookieOptions);
        res.clearCookie("refreshToken", clearCookieOptions);
        return next(new AppError("Session expired or invalid", 401, "SESSION_EXPIRED"));
      }
    }

    // N-M8: IP binding check (/24 comparison)
    // Compares incoming request IP with stored session IP. On a gross mismatch,
    // revokes the entire token family and forces re-login.
    const incomingIp = (req.ip || (req.socket?.remoteAddress as string) || "").trim();
    const storedIp = (session.ip || "").trim();
    if (storedIp && incomingIp) {
      if (!isSameSubnet(storedIp, incomingIp)) {
        if (session.familyId) {
          await Session.updateMany(
            { familyId: session.familyId, revokedAt: { $exists: false } },
            { $set: { revokedAt: new Date() } }
          );
        }
        res.clearCookie("accessToken", clearCookieOptions);
        res.clearCookie("refreshToken", clearCookieOptions);
        return next(new AppError("Session expired or invalid", 401, "SESSION_EXPIRED"));
      }
    }

    const user = await User.findById(session.userId);
    if (!user || user.status !== UserStatus.ACTIVE) {
      res.clearCookie("accessToken", clearCookieOptions);
      res.clearCookie("refreshToken", clearCookieOptions);
      return next(new AppError("User account issue", 401, "UNAUTHORIZED"));
    }

    // A-M2: Reject refresh if tokenVersion was bumped since this session was minted
    if ((session.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
      await Session.updateOne(
        { _id: session._id, revokedAt: { $exists: false } },
        { $set: { revokedAt: new Date() } }
      );
      res.clearCookie("accessToken", clearCookieOptions);
      res.clearCookie("refreshToken", clearCookieOptions);
      return next(new AppError("Session is no longer valid. Please log in again.", 401, "SESSION_EXPIRED"));
    }

    // A-M3: Atomically revoke presented token so concurrent refresh cannot both succeed
    const rotatedSession = await Session.findOneAndUpdate(
      { _id: session._id, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date(), lastUsedAt: new Date() } },
      { returnDocument: "after" }
    );
    if (!rotatedSession) {
      if (session.familyId) {
        await Session.updateMany(
          { familyId: session.familyId, revokedAt: { $exists: false } },
          { $set: { revokedAt: new Date() } }
        );
      }
      res.clearCookie("accessToken", clearCookieOptions);
      res.clearCookie("refreshToken", clearCookieOptions);
      return next(new AppError("Session expired or invalid", 401, "SESSION_EXPIRED"));
    }

    const currentTokenVersion = user.tokenVersion || 0;
    const originalAuthTime =
      typeof session.authTime === "number"
        ? session.authTime
        : Math.floor((session.createdAt?.getTime?.() || 0) / 1000);
    const { accessToken, refreshToken: newRefreshToken } = generateTokens(
      user._id.toString(),
      user.role,
      currentTokenVersion,
      originalAuthTime
    );
    await createRefreshSession(
      user._id,
      newRefreshToken,
      session.familyId,
      req,
      currentTokenVersion,
      originalAuthTime
    );

    res.cookie("accessToken", accessToken, accessTokenCookieOptions);
    res.cookie("refreshToken", newRefreshToken, refreshTokenCookieOptions);

    // N-H2: Do not return accessToken in body
    res.status(200).json({
      success: true,
      data: { refreshed: true },
    });
  } catch (error) {
    next(error);
  }
};

export const logout = async (req: Request, res: Response, next: NextFunction) => {
  try {
    let targetUserId: string | null = null;
    const { refreshToken } = req.cookies || {};
    if (refreshToken) {
      const session = await findSessionByToken(refreshToken);
      if (session) {
        targetUserId = session.userId?.toString() || null;
        if (!session.revokedAt) {
          session.revokedAt = new Date();
          await session.save();
        }
      }
    }

    if (!targetUserId) {
      const authHeader = req.headers.authorization;
      const rawAccess =
        (authHeader && authHeader.startsWith("Bearer ") ? authHeader.split(" ")[1] : undefined) ||
        req.cookies?.accessToken ||
        req.cookies?.token;
      if (rawAccess) {
        try {
          const decoded = jwt.verify(rawAccess, getJwtAccessSecret(), { algorithms: ["HS256"] }) as { sub?: string };
          if (decoded?.sub) targetUserId = decoded.sub;
        } catch {}
      }
    }

    // M-14: Revoke only the presented session (multi-device sessions stay active).
    res.clearCookie("accessToken", clearCookieOptions);
    res.clearCookie("refreshToken", clearCookieOptions);
    res.status(200).json({ success: true, message: "Logged out successfully" });
  } catch (error) {
    next(error);
  }
};

export interface ParsedDeviceInfo {
  device: string;
  browser: string;
  os: string;
  isMobile: boolean;
}

export function parseUserAgentDevice(userAgent?: string | null): ParsedDeviceInfo {
  const ua = typeof userAgent === "string" ? userAgent.trim() : "";
  if (!ua) {
    return { device: "Unknown device", browser: "Unknown", os: "Unknown", isMobile: false };
  }

  const isMobile = /Mobile|Android|iPhone|iPad|iPod|Opera Mini|IEMobile/i.test(ua);

  let browser = "Unknown";
  if (/Edg\//i.test(ua) || /Edge\//i.test(ua)) {
    browser = "Edge";
  } else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) {
    browser = "Opera";
  } else if (/CriOS/i.test(ua) || /Chrome\//i.test(ua)) {
    browser = "Chrome";
  } else if (/FxiOS/i.test(ua) || /Firefox\//i.test(ua)) {
    browser = "Firefox";
  } else if (/Safari\//i.test(ua)) {
    browser = "Safari";
  }

  let os = "Unknown";
  if (/iPhone|iPad|iPod/i.test(ua)) {
    os = "iOS";
  } else if (/Android/i.test(ua)) {
    os = "Android";
  } else if (/Windows/i.test(ua)) {
    os = "Windows";
  } else if (/Mac OS X|Macintosh/i.test(ua)) {
    os = "macOS";
  } else if (/Linux/i.test(ua)) {
    os = "Linux";
  }

  let device = "Unknown device";
  if (browser !== "Unknown" && os !== "Unknown") {
    device = `${browser} on ${os}`;
  } else if (browser !== "Unknown") {
    device = browser;
  } else if (os !== "Unknown") {
    device = os;
  }

  return { device, browser, os, isMobile };
}

export function maskIpAddress(rawIp?: string | null): string {
  const ip = typeof rawIp === "string" ? rawIp.trim() : "";
  if (!ip) return "Unknown";

  const normalized = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(normalized)) {
    const parts = normalized.split(".");
    return `${parts[0]}.${parts[1]}.*.*`;
  }

  if (normalized.includes(":")) {
    const parts = normalized.split(":").filter((_, idx) => idx < 2);
    return `${parts.join(":")}:****`;
  }

  return "Masked";
}

export const listSessions = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return next(new AppError("Not authenticated", 401, "UNAUTHORIZED"));
    }

    const rawRefresh = req.cookies?.refreshToken;
    const currentTokenHash =
      typeof rawRefresh === "string" && rawRefresh.trim() ? sha256Hex(rawRefresh) : null;

    const sessions = await Session.find({
      userId,
      revokedAt: { $exists: false },
      expiresAt: { $gt: new Date() },
    })
      .sort({ lastUsedAt: -1 })
      .limit(50)
      .select("_id tokenHash lastUsedAt createdAt userAgent ip")
      .lean();

    const data = sessions.map((s) => {
      const parsed = parseUserAgentDevice(s.userAgent);
      const isCurrent = Boolean(currentTokenHash && s.tokenHash && s.tokenHash === currentTokenHash);
      return {
        id: s._id.toString(),
        device: parsed.device,
        browser: parsed.browser,
        os: parsed.os,
        isMobile: parsed.isMobile,
        ip: maskIpAddress(s.ip),
        lastUsedAt: s.lastUsedAt,
        createdAt: s.createdAt,
        isCurrent,
      };
    });

    res.status(200).json({
      success: true,
      data: { sessions: data },
    });
  } catch (error) {
    next(error);
  }
};

export const revokeSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return next(new AppError("Not authenticated", 401, "UNAUTHORIZED"));
    }

    const sessionId = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(sessionId)) {
      return next(new AppError("Session not found", 404, "SESSION_NOT_FOUND"));
    }

    const session = await Session.findOne({ _id: sessionId, userId });
    if (!session) {
      return next(new AppError("Session not found", 404, "SESSION_NOT_FOUND"));
    }

    if (!session.revokedAt) {
      session.revokedAt = new Date();
      await session.save();
    }

    const rawRefresh = req.cookies?.refreshToken;
    const currentTokenHash =
      typeof rawRefresh === "string" && rawRefresh.trim() ? sha256Hex(rawRefresh) : null;
    const revokedCurrent = Boolean(currentTokenHash && session.tokenHash && session.tokenHash === currentTokenHash);

    // A-H1: Bump tokenVersion to invalidate the revoked device's access token immediately.
    // If revoking another device while current device has a live session, keep current device alive.
    const updatedUser = await User.findOneAndUpdate(
      { _id: userId },
      { $inc: { tokenVersion: 1 } },
      { returnDocument: "after" }
    );

    if (revokedCurrent) {
      res.clearCookie("accessToken", clearCookieOptions);
      res.clearCookie("refreshToken", clearCookieOptions);
    } else if (updatedUser && currentTokenHash) {
      const newVer = updatedUser.tokenVersion || 0;
      const currentSess = await Session.findOneAndUpdate(
        { userId, tokenHash: currentTokenHash, revokedAt: { $exists: false } },
        { $set: { tokenVersion: newVer } },
        { returnDocument: "after" }
      );
      if (currentSess) {
        const originalAuthTime =
          typeof currentSess.authTime === "number"
            ? currentSess.authTime
            : Math.floor((currentSess.createdAt?.getTime?.() || 0) / 1000);
        const { accessToken } = generateTokens(
          updatedUser._id.toString(),
          updatedUser.role,
          newVer,
          originalAuthTime
        );
        res.cookie("accessToken", accessToken, accessTokenCookieOptions);
      }
    }

    res.status(200).json({
      success: true,
      message: "Device logged out successfully",
      data: { id: session._id.toString(), revokedCurrent },
    });
  } catch (error) {
    next(error);
  }
};

export const revokeOtherSessions = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return next(new AppError("Not authenticated", 401, "UNAUTHORIZED"));
    }

    const rawRefresh = req.cookies?.refreshToken;
    const currentTokenHash =
      typeof rawRefresh === "string" && rawRefresh.trim() ? sha256Hex(rawRefresh) : null;

    if (!currentTokenHash) {
      return next(
        new AppError(
          "Current device session could not be identified. Please sign in again.",
          400,
          "CURRENT_SESSION_REQUIRED"
        )
      );
    }

    const user = await User.findById(userId);
    if (!user || user.status !== UserStatus.ACTIVE) {
      return next(new AppError("Not authenticated", 401, "UNAUTHORIZED"));
    }

    // N-M10: Increment tokenVersion to immediately invalidate other devices' access tokens
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();

    const result = await Session.updateMany(
      {
        userId,
        revokedAt: { $exists: false },
        tokenHash: { $ne: currentTokenHash },
      },
      { $set: { revokedAt: new Date() } }
    );

    const currentSess = await Session.findOneAndUpdate(
      { userId, tokenHash: currentTokenHash, revokedAt: { $exists: false } },
      { $set: { tokenVersion: user.tokenVersion } },
      { returnDocument: "after" }
    );

    const originalAuthTime = currentSess
      ? (typeof currentSess.authTime === "number"
          ? currentSess.authTime
          : Math.floor((currentSess.createdAt?.getTime?.() || 0) / 1000))
      : (typeof (req as any).user?.authTime === "number" ? (req as any).user.authTime : 0);

    // Re-issue only the current device's access token with the bumped tokenVersion;
    // preserve the original authTime so session rotation never bypasses recent-auth checks.
    const { accessToken } = generateTokens(
      user._id.toString(),
      user.role,
      user.tokenVersion,
      originalAuthTime
    );
    res.cookie("accessToken", accessToken, accessTokenCookieOptions);

    res.status(200).json({
      success: true,
      message: "Other devices logged out successfully",
      data: { revokedCount: result.modifiedCount || 0 },
    });
  } catch (error) {
    next(error);
  }
};

export const me = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return next(new AppError("Not authenticated", 401, "UNAUTHORIZED"));
    }

    const user = await User.findById(userId);
    if (!user) {
      return next(new AppError("User not found", 404, "NOT_FOUND"));
    }

    res.status(200).json({
      success: true,
      data: {
        user: {
          id: user._id,
          name: user.name,
          email: user.email || "",
          phone: user.phone || "",
          role: user.role,
          status: user.status,
          avatar: user.avatar,
          customRoleId: user.customRoleId || null,
          emailVerified: user.emailVerified,
          phoneVerified: user.phoneVerified,
          hasPassword: Boolean(user.passwordHash),
        }
      },
    });
  } catch (error) {
    next(error);
  }
};

export const updateProfile = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return next(new AppError("Not authenticated", 401, "UNAUTHORIZED"));
    }

    const { name, phone, email } = req.body;

    if (!name || typeof name !== "string" || !name.trim()) {
      return next(new AppError("Name is required", 400, "VALIDATION_ERROR"));
    }

    const cleanName = name.trim().slice(0, 100);
    let cleanPhone: string | undefined = undefined;

    if (phone !== undefined && phone !== null) {
      const rawPhone = String(phone).trim();
      if (rawPhone.length > 0) {
        const canonical = normalizeIndianPhone(rawPhone);
        if (!canonical) {
          return next(new AppError("Please provide a valid 10-digit Indian mobile number", 400, "INVALID_PHONE"));
        }

        const lookupList = phoneLookupCandidates(canonical);
        const existing = await User.findOne({
          phone: { $in: lookupList },
          _id: { $ne: userId },
        });
        if (existing) {
          return next(new AppError("This mobile number is already linked to another account", 409, "PHONE_ALREADY_EXISTS"));
        }
        cleanPhone = canonical;
      } else {
        cleanPhone = undefined;
      }
    }

    const user = await User.findById(userId);
    if (!user) {
      return next(new AppError("User not found", 404, "NOT_FOUND"));
    }

    let verificationEmailSent = false;
    if (email !== undefined && email !== null && String(email).trim().length > 0) {
      const cleanEmail = String(email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return next(new AppError("Please provide a valid email address", 400, "INVALID_EMAIL"));
      }
      const hasRealEmail = Boolean(user.email && !user.email.toLowerCase().endsWith(".local"));
      if (!hasRealEmail) {
        assertRecentAuth(req, "Please re-authenticate before adding an email address to your account.");
        const existingEmail = await User.findOne({
          email: cleanEmail,
          _id: { $ne: userId },
        });
        if (existingEmail) {
          return next(new AppError("This email address is already linked to another account", 409, "EMAIL_ALREADY_EXISTS"));
        }
        // Keep pendingEmail unverified and do NOT make it login-capable (user.email) until verified
        user.pendingEmail = cleanEmail;
        user.emailVerified = false;

        const otp = crypto.randomInt(100000, 1000000).toString();
        const verificationToken = crypto.randomBytes(32).toString("hex");
        const verificationExpiresAt = new Date(Date.now() + 15 * 60 * 1000);

        await EmailVerificationToken.deleteMany({ userId: user._id });
        await EmailVerificationToken.create({
          userId: user._id,
          email: cleanEmail,
          otp: hashOtp(otp),
          token: sha256Hex(verificationToken),
          failedAttempts: 0,
          expiresAt: verificationExpiresAt,
        });

        await emailService.sendVerificationEmail(
          cleanEmail,
          otp,
          verificationToken,
          user._id.toString(),
          cleanName
        );
        verificationEmailSent = true;
      } else if (cleanEmail !== user.email?.toLowerCase()) {
        return next(
          new AppError(
            "Email cannot be changed directly for security and order verification.",
            400,
            "EMAIL_IMMUTABLE"
          )
        );
      }
    }

    user.name = cleanName;
    if (phone !== undefined) {
      const currentCanonical = user.phone ? normalizeIndianPhone(user.phone) || user.phone : undefined;
      const nextCanonical = cleanPhone ? normalizeIndianPhone(cleanPhone) || cleanPhone : undefined;
      if (user.phoneVerified && nextCanonical !== currentCanonical) {
        return next(
          new AppError(
            "Verified mobile numbers can only be changed through the WhatsApp OTP verification flow.",
            403,
            "VERIFIED_PHONE_PROTECTED"
          )
        );
      }
      if (cleanPhone !== user.phone) {
        (user as any).phoneVerified = false;
        user.phone = cleanPhone;
      }
    }
    await user.save();

    res.status(200).json({
      success: true,
      message: verificationEmailSent
        ? "Profile updated. A verification code has been sent to your email."
        : "Profile updated successfully",
      data: {
        verificationEmailSent,
        user: {
          id: user._id,
          name: user.name,
          email: user.email || "",
          phone: user.phone || "",
          role: user.role,
          status: user.status,
          avatar: user.avatar,
          customRoleId: user.customRoleId || null,
          emailVerified: user.emailVerified,
          phoneVerified: user.phoneVerified,
          hasPassword: Boolean(user.passwordHash),
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

export const forgotPassword = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validatedData = forgotPasswordSchema.parse(req.body);
    const user = await User.findOne({ email: validatedData.email.trim().toLowerCase() });

    const genericMessage = "If an account exists for this email, password reset instructions will be sent.";

    if (!user || user.status !== UserStatus.ACTIVE) {
      // N-L1: Dummy work to prevent timing side-channel
      await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 10);
      return res.status(200).json({ success: true, message: genericMessage });
    }

    const resetToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = sha256Hex(resetToken);
    const bcryptHash = await bcrypt.hash(resetToken, 10);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    // Invalidate any previous unexpired reset tokens for this user
    await PasswordResetToken.deleteMany({ userId: user._id });

    // M1: Store sha256(token) alongside bcrypt hash for indexed O(1) query
    await PasswordResetToken.create({
      userId: user._id,
      tokenHash,
      bcryptHash,
      expiresAt,
    });
    if (user.email) {
      await emailService.sendPasswordResetEmail(user.email, resetToken, user._id.toString());
    }

    const resetUrl = `${process.env.FRONTEND_URL || "http://localhost:3000"}/reset-password?token=${resetToken}`;

    res.status(200).json({
      success: true,
      message: genericMessage,
      // Never disclose reset material in production, regardless of any flag.
      ...(isMockEmailAllowed() ? { data: { resetUrl, resetToken } } : {}),
    });
  } catch (error) {
    next(error);
  }
};

export const resetPassword = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validatedData = resetPasswordSchema.parse(req.body);

    // N-M7: Check breached password
    if (await checkPwnedPassword(validatedData.newPassword)) {
      return next(
        new AppError(
          "This password has appeared in a known data breach. Please choose a more secure password.",
          400,
          "COMPROMISED_PASSWORD"
        )
      );
    }

    const inputToken = validatedData.token.trim();
    const tokenHash = sha256Hex(inputToken);

    // M1: Indexed O(1) query instead of scanning all unexpired tokens with bcrypt in a loop
    const validTokenDoc = await PasswordResetToken.findOne({ 
      tokenHash,
      usedAt: { $exists: false },
      expiresAt: { $gt: new Date() }
    });

    if (!validTokenDoc) {
      return next(new AppError("Invalid or expired reset token", 400, "INVALID_TOKEN"));
    }

    if (validTokenDoc.bcryptHash) {
      const isMatch = await bcrypt.compare(inputToken, validTokenDoc.bcryptHash);
      if (!isMatch) {
        return next(new AppError("Invalid or expired reset token", 400, "INVALID_TOKEN"));
      }
    }

    const user = await User.findById(validTokenDoc.userId);
    if (!user) {
      return next(new AppError("Invalid or expired reset token", 400, "INVALID_TOKEN"));
    }

    // N-L2: Atomic consumption of reset token to prevent concurrent replay race
    const consumedToken = await PasswordResetToken.findOneAndUpdate(
      { _id: validTokenDoc._id, usedAt: { $exists: false } },
      { $set: { usedAt: new Date() } }
    );
    if (!consumedToken) {
      return next(new AppError("Reset token has already been used", 400, "TOKEN_ALREADY_USED"));
    }

    const wasEmailVerified = Boolean(user.emailVerified);
    const salt = await bcrypt.genSalt(12);
    user.passwordHash = await bcrypt.hash(validatedData.newPassword, salt);
    user.emailVerified = true;
    // H-02: If a phone was verified while email was still unverified, revoke phoneVerified on email recovery
    if (!wasEmailVerified && user.phoneVerified) {
      user.phoneVerified = false;
    }
    // N-M10: Increment tokenVersion to immediately revoke all existing access tokens
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    // A-M5: Clear lockout counters on password reset
    user.failedLoginAttempts = 0;
    user.lockedUntil = undefined;
    await user.save();

    // Revoke all existing sessions for security
    await Session.updateMany(
      { userId: user._id, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } }
    );

    res.status(200).json({ success: true, message: "Password reset successful. Please login again." });
  } catch (error) {
    next(error);
  }
};

export const verifyEmail = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validatedData = verifyEmailSchema.parse(req.body);

    let tokenDoc: any = null;

    if (validatedData.token) {
      const hashedToken = sha256Hex(validatedData.token.trim());
      tokenDoc = await EmailVerificationToken.findOne({
        token: hashedToken,
        usedAt: { $exists: false },
        expiresAt: { $gt: new Date() },
      });

      if (!tokenDoc) {
        return next(
          new AppError(
            "Invalid or expired verification code. Please request a new one.",
            400,
            "INVALID_VERIFICATION_CODE"
          )
        );
      }

      if ((tokenDoc.failedAttempts || 0) >= 5) {
        return next(
          new AppError(
            "Verification code locked due to too many failed attempts. Please request a new one.",
            400,
            "VERIFICATION_LOCKED"
          )
        );
      }
    } else if (validatedData.email && validatedData.otp) {
      const normalizedEmail = validatedData.email.trim().toLowerCase();
      tokenDoc = await EmailVerificationToken.findOne({
        email: normalizedEmail,
        usedAt: { $exists: false },
        expiresAt: { $gt: new Date() },
      }).sort({ createdAt: -1 });

      if (!tokenDoc) {
        return next(
          new AppError(
            "Invalid or expired verification code. Please request a new one.",
            400,
            "INVALID_VERIFICATION_CODE"
          )
        );
      }

      if ((tokenDoc.failedAttempts || 0) >= 5) {
        return next(
          new AppError(
            "Verification code locked due to too many failed attempts. Please request a new one.",
            400,
            "VERIFICATION_LOCKED"
          )
        );
      }

      // N-M1: Peppered HMAC-SHA256 comparison with constant-time equality check
      const inputOtpHash = hashOtp(validatedData.otp.trim());
      const isOtpMatch =
        tokenDoc.otp.length === inputOtpHash.length &&
        crypto.timingSafeEqual(Buffer.from(tokenDoc.otp), Buffer.from(inputOtpHash));

      if (!isOtpMatch) {
        // N-M2: Atomic failure increment
        const updatedToken = await EmailVerificationToken.findOneAndUpdate(
          { _id: tokenDoc._id },
          { $inc: { failedAttempts: 1 } },
          { returnDocument: 'after' }
        );

        if ((updatedToken?.failedAttempts || 0) >= 5) {
          return next(
            new AppError(
              "Verification code locked due to too many failed attempts. Please request a new one.",
              400,
              "VERIFICATION_LOCKED"
            )
          );
        }

        return next(
          new AppError(
            "Invalid or expired verification code. Please request a new one.",
            400,
            "INVALID_VERIFICATION_CODE"
          )
        );
      }
    } else {
      return next(
        new AppError(
          "Invalid or expired verification code. Please request a new one.",
          400,
          "INVALID_VERIFICATION_CODE"
        )
      );
    }

    const user = await User.findById(tokenDoc.userId);
    if (!user) {
      return next(new AppError("User account not found", 404, "USER_NOT_FOUND"));
    }
    if (user.status !== UserStatus.ACTIVE) {
      return next(new AppError("Your account is not active. Please contact support.", 403, "ACCOUNT_INACTIVE"));
    }

    const tokenEmail = (tokenDoc.email || "").trim().toLowerCase();
    const expectedEmail = (user.pendingEmail || user.email || "").trim().toLowerCase();
    if (!tokenEmail || !expectedEmail || tokenEmail !== expectedEmail) {
      return next(
        new AppError(
          "Verification token does not match the pending email address on this account.",
          400,
          "INVALID_VERIFICATION_CODE"
        )
      );
    }

    // N-L2: Atomic consumption to prevent race condition on usedAt
    const consumedToken = await EmailVerificationToken.findOneAndUpdate(
      { _id: tokenDoc._id, usedAt: { $exists: false } },
      { $set: { usedAt: new Date() } }
    );
    if (!consumedToken) {
      return next(
        new AppError(
          "Verification code has already been used. Please request a new one.",
          400,
          "TOKEN_ALREADY_USED"
        )
      );
    }

    if (user.pendingEmail) {
      const existingOther = await User.findOne({
        email: tokenEmail,
        _id: { $ne: user._id },
      }).lean();
      if (existingOther) {
        return next(new AppError("This email address is already linked to another account", 409, "EMAIL_ALREADY_EXISTS"));
      }
      user.email = tokenEmail;
      user.pendingEmail = undefined;
    }
    user.emailVerified = true;
    await user.save();

    // Clean up any remaining verification tokens for this user
    await EmailVerificationToken.deleteMany({
      userId: user._id,
      _id: { $ne: tokenDoc._id },
    });

    const currentTokenVersion = user.tokenVersion || 0;
    const { accessToken, refreshToken } = generateTokens(user._id.toString(), user.role, currentTokenVersion);
    const familyId = crypto.randomBytes(16).toString("hex");
    await createRefreshSession(user._id, refreshToken, familyId, req, currentTokenVersion);

    res.cookie("accessToken", accessToken, accessTokenCookieOptions);
    res.cookie("refreshToken", refreshToken, refreshTokenCookieOptions);

    // N-H2: Do not return accessToken in body — httpOnly cookies only
    res.status(200).json({
      success: true,
      message: "Email verified successfully!",
      data: {
        user: {
          id: user._id,
          name: user.name,
          email: user.email || "",
          role: user.role,
          emailVerified: true,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

export const resendVerification = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validatedData = resendVerificationSchema.parse(req.body);
    const normalizedEmail = validatedData.email.trim().toLowerCase();

    const user = await User.findOne({ email: normalizedEmail });
    const genericMessage =
      "If an unverified account exists for this email, a verification code has been sent.";

    // N-M3 & N-L1: Prevent user enumeration and timing leak for already verified or non-existent accounts
    if (!user || user.status !== UserStatus.ACTIVE || user.emailVerified) {
      await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 10);
      return res.status(200).json({ success: true, message: genericMessage });
    }

    // Invalidate previous tokens
    await EmailVerificationToken.deleteMany({ email: normalizedEmail });

    const otp = crypto.randomInt(100000, 1000000).toString();
    const verificationToken = crypto.randomBytes(32).toString("hex");
    const verificationExpiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

    // N-M1: Store HMAC-SHA256(otp) and sha256(token) at rest with failed-attempts counter
    await EmailVerificationToken.create({
      userId: user._id,
      email: normalizedEmail,
      otp: hashOtp(otp),
      token: sha256Hex(verificationToken),
      failedAttempts: 0,
      expiresAt: verificationExpiresAt,
    });

    await emailService.sendVerificationEmail(
      normalizedEmail,
      otp,
      verificationToken,
      user._id.toString(),
      user.name
    );

    res.status(200).json({
      success: true,
      message: genericMessage,
    });
  } catch (error) {
    next(error);
  }
};

export const googleAuth = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validatedData = googleAuthSchema.parse(req.body);

    let googleProfile: {
      sub: string;
      email: string;
      name?: string;
      picture?: string;
      email_verified?: boolean;
    } | null = null;

    // 1. Google ID Token (credential): the signature is ALWAYS verified by
    // Google. Unsigned JWT payloads must never be decoded and trusted.
    if (validatedData.credential) {
      if (!process.env.GOOGLE_CLIENT_ID) {
        return next(
          new AppError(
            "Google sign-in is not configured on the backend server",
            503,
            "GOOGLE_AUTH_UNCONFIGURED"
          )
        );
      }

      try {
        const ticket = await googleClient.verifyIdToken({
          idToken: validatedData.credential,
          audience: process.env.GOOGLE_CLIENT_ID,
        });
        const payload = ticket.getPayload();
        if (!payload || !payload.email) {
          return next(new AppError("Failed to extract Google account email", 400, "INVALID_GOOGLE_CREDENTIAL"));
        }
        // N-M6: Require email_verified to be explicitly true from Google payload
        if (payload.email_verified !== true) {
          return next(new AppError("Google account email is not verified by Google", 401, "GOOGLE_EMAIL_UNVERIFIED"));
        }
        googleProfile = {
          sub: payload.sub,
          email: payload.email,
          name: payload.name,
          picture: payload.picture,
          email_verified: Boolean(payload.email_verified),
        };
      } catch (err: any) {
        if (err instanceof AppError) return next(err);
        // No development fallback: an unverified token is always rejected.
        return next(new AppError("Invalid Google credential", 401, "INVALID_GOOGLE_CREDENTIAL"));
      }
    } else if (validatedData.mockUser) {
      if (!isMockAuthAllowed()) {
        return next(new AppError("Mock authentication is not permitted in production", 403, "FORBIDDEN"));
      }
      googleProfile = {
        sub: validatedData.mockUser.googleId || `google_mock_${Date.now()}`,
        email: validatedData.mockUser.email,
        name: validatedData.mockUser.name,
        picture: validatedData.mockUser.avatar,
        email_verified: true,
      };
    }

    if (!googleProfile || !googleProfile.email) {
      return next(new AppError("Failed to retrieve Google profile", 400, "GOOGLE_PROFILE_ERROR"));
    }

    const normalizedEmail = googleProfile.email.trim().toLowerCase();

    // Find existing user by googleId or by email (linking accounts!)
    let user = await User.findOne({
      $or: [{ googleId: googleProfile.sub }, { email: normalizedEmail }],
    });

    if (user) {
      // Mock auth cannot compromise administrative accounts without password verification
      if (validatedData.mockUser && (user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN)) {
        if (!validatedData.adminPassword && !user.googleId) {
          return res.status(403).json({
            success: false,
            code: "ADMIN_LINK_PASSWORD_REQUIRED",
            message: "To link your Google account with your administrator profile, please enter your admin password.",
            data: {
              requiresAdminPassword: true,
              email: user.email || "",
            },
          });
        }
        if (!validatedData.adminPassword && !process.env.TEST_ALLOW_ADMIN_MOCK) {
          return next(new AppError("Mock authentication cannot access administrative roles", 403, "FORBIDDEN"));
        }
      }

      // N-M3: Uniform response for non-active statuses
      if (user.status !== UserStatus.ACTIVE) {
        return next(new AppError("Invalid email or password", 401, "INVALID_CREDENTIALS"));
      }

      // Link googleId if not yet linked
      if (!user.googleId) {
        // N-M6: For administrative roles, require explicit password verification before linking
        if (user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN) {
          if (!validatedData.adminPassword) {
            return res.status(403).json({
              success: false,
              code: "ADMIN_LINK_PASSWORD_REQUIRED",
              message: "To link your Google account with your administrator profile, please enter your admin password.",
              data: {
                requiresAdminPassword: true,
                email: user.email || "",
              },
            });
          }

          const isPasswordValid = await bcrypt.compare(validatedData.adminPassword, user.passwordHash || "");
          if (!isPasswordValid) {
            return next(
              new AppError(
                "Invalid admin password. Account linking failed.",
                401,
                "INVALID_CREDENTIALS"
              )
            );
          }
        }

        // N-M6: Require local email to be verified before account linking
        if (!user.emailVerified) {
          return next(
            new AppError(
              "Cannot link Google account to an unverified email address. Please verify your email first.",
              403,
              "EMAIL_NOT_VERIFIED"
            )
          );
        }
        user.googleId = googleProfile.sub;
      }
      user.lastLoginAt = new Date();
      await user.save();
    } else {
      // Create fresh customer account with pre-verified email from Google
      user = await User.create({
        name: googleProfile.name || normalizedEmail.split("@")[0],
        email: normalizedEmail,
        googleId: googleProfile.sub,
        authProvider: "google",
        avatar: googleProfile.picture,
        emailVerified: true, // Google pre-verifies email
        role: UserRole.CUSTOMER,
        status: UserStatus.ACTIVE,
        lastLoginAt: new Date(),
        failedLoginAttempts: 0,
        tokenVersion: 0,
      });
    }

    const currentTokenVersion = user.tokenVersion || 0;
    const { accessToken, refreshToken } = generateTokens(user._id.toString(), user.role, currentTokenVersion);
    const familyId = crypto.randomBytes(16).toString("hex");
    await createRefreshSession(user._id, refreshToken, familyId, req, currentTokenVersion);

    res.cookie("accessToken", accessToken, accessTokenCookieOptions);
    res.cookie("refreshToken", refreshToken, refreshTokenCookieOptions);

    // N-H2: Do not return accessToken in body — httpOnly cookies only
    res.status(200).json({
      success: true,
      message: "Successfully signed in with Google",
      data: {
        user: {
          id: user._id,
          name: user.name,
          email: user.email || "",
          role: user.role,
          avatar: user.avatar,
          customRoleId: user.customRoleId || null,
          emailVerified: user.emailVerified,
          authProvider: user.authProvider || "google",
          hasPassword: Boolean(user.passwordHash),
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

const getAccountStateSnapshot = (user: IUser): string =>
  `${user.status}:${user.tokenVersion ?? 0}:${Boolean(user.passwordHash)}:${Boolean(user.phoneVerified)}:${user.phone || ""}`;

const acquireOtpCooldown = async (canonicalPhone: string, purpose: PhoneOtpPurpose): Promise<void> => {
  const now = new Date();
  const key = `${canonicalPhone}:${purpose}`;
  try {
    await PhoneOtpCooldown.findOneAndUpdate(
      { key, cooldownUntil: { $lte: now } },
      {
        $set: {
          cooldownUntil: new Date(now.getTime() + 60 * 1000),
          expiresAt: new Date(now.getTime() + 120 * 1000),
        },
      },
      { upsert: true, returnDocument: "after" }
    );
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: number }).code === 11000) {
      throw new AppError("Please wait 60 seconds before requesting a new OTP.", 429, "OTP_COOLDOWN");
    }
    throw err;
  }
};

const releaseOtpCooldown = async (canonicalPhone: string, purpose: PhoneOtpPurpose): Promise<void> => {
  const key = `${canonicalPhone}:${purpose}`;
  await PhoneOtpCooldown.updateOne({ key }, { $set: { cooldownUntil: new Date(0) } }).catch(() => {});
};

const issueAndSendPhoneOtp = async (params: {
  phone: string;
  purpose: PhoneOtpPurpose;
  challengeId: string;
  userId?: mongoose.Types.ObjectId;
  expectedAccountState?: string;
}): Promise<void> => {
  const { phone, purpose, challengeId, userId, expectedAccountState } = params;
  const otp = crypto.randomInt(100000, 1000000).toString();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

  // Invalidate prior unused OTPs for this phone + purpose before issuing a new one
  await PhoneOtpToken.updateMany(
    { phone, purpose, usedAt: { $exists: false } },
    { $set: { usedAt: new Date() } }
  );

  const tokenDoc = await PhoneOtpToken.create({
    ...(userId ? { userId } : {}),
    challengeId,
    phone,
    purpose,
    ...(expectedAccountState ? { expectedAccountState } : {}),
    otp: hashOtp(otp),
    failedAttempts: 0,
    expiresAt,
  });

  try {
    await otpService.sendOtp(phone, otp);
  } catch (err) {
    // Do not leave an un-delivered OTP active and do not block legitimate retries for 60s
    await PhoneOtpToken.updateOne({ _id: tokenDoc._id }, { $set: { usedAt: new Date() } }).catch(() => {});
    await releaseOtpCooldown(phone, purpose);
    throw err;
  }
};

const verifyAndConsumePhoneOtp = async (params: {
  canonicalPhone: string;
  otp: string;
  purpose: PhoneOtpPurpose;
  expectedUserId?: mongoose.Types.ObjectId;
  expectedChallengeId?: string;
  expectedAccountState?: string;
  onFailedAttempt?: () => Promise<void>;
}) => {
  const {
    canonicalPhone,
    otp,
    purpose,
    expectedUserId,
    expectedChallengeId,
    expectedAccountState,
    onFailedAttempt,
  } = params;

  const queryFilter: Record<string, unknown> = {
    phone: canonicalPhone,
    purpose,
    usedAt: { $exists: false },
    expiresAt: { $gt: new Date() },
    ...(expectedUserId ? { userId: expectedUserId } : {}),
    ...(expectedChallengeId ? { challengeId: expectedChallengeId } : {}),
  };

  const tokenDoc = await PhoneOtpToken.findOne(queryFilter).sort({ createdAt: -1 });

  if (!tokenDoc) {
    throw new AppError("Invalid or expired OTP. Please request a new one.", 400, "INVALID_OTP");
  }

  if (expectedUserId && tokenDoc.userId?.toString() !== expectedUserId.toString()) {
    throw new AppError("Invalid or expired OTP. Please request a new one.", 400, "INVALID_OTP");
  }

  if (expectedChallengeId && tokenDoc.challengeId !== expectedChallengeId) {
    throw new AppError("Invalid or expired OTP. Please request a new one.", 400, "INVALID_OTP");
  }

  if (expectedAccountState && tokenDoc.expectedAccountState !== expectedAccountState) {
    throw new AppError("OTP is no longer valid due to an account state change. Please request a new one.", 400, "INVALID_OTP");
  }

  if ((tokenDoc.failedAttempts || 0) >= 5) {
    throw new AppError(
      "OTP locked due to too many failed attempts. Please request a new one.",
      400,
      "VERIFICATION_LOCKED"
    );
  }

  const submittedHash = Buffer.from(hashOtp(otp.trim()));
  const storedHash = Buffer.from(tokenDoc.otp);
  const isMatch =
    submittedHash.length === storedHash.length && crypto.timingSafeEqual(submittedHash, storedHash);

  if (!isMatch) {
    const updatedToken = await PhoneOtpToken.findOneAndUpdate(
      { _id: tokenDoc._id, usedAt: { $exists: false }, failedAttempts: { $lt: 5 } },
      { $inc: { failedAttempts: 1 } },
      { returnDocument: "after" }
    );
    if (onFailedAttempt) {
      await onFailedAttempt();
    }
    if (!updatedToken || updatedToken.failedAttempts >= 5) {
      throw new AppError(
        "OTP locked due to too many failed attempts. Please request a new one.",
        400,
        "VERIFICATION_LOCKED"
      );
    }
    throw new AppError("Invalid or expired OTP. Please request a new one.", 400, "INVALID_OTP");
  }

  const consumed = await PhoneOtpToken.findOneAndUpdate(
    {
      _id: tokenDoc._id,
      phone: canonicalPhone,
      purpose,
      ...(expectedUserId ? { userId: expectedUserId } : {}),
      ...(expectedChallengeId ? { challengeId: expectedChallengeId } : {}),
      ...(expectedAccountState ? { expectedAccountState } : {}),
      usedAt: { $exists: false },
      expiresAt: { $gt: new Date() },
      failedAttempts: { $lt: 5 },
    },
    { $set: { usedAt: new Date() } }
  );

  if (!consumed) {
    throw new AppError("OTP has already been used or expired. Please request a new one.", 400, "INVALID_OTP");
  }
};

export const sendPhoneOtp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validatedData = sendPhoneOtpSchema.parse(req.body);
    const canonicalPhone = normalizeIndianPhone(validatedData.phone)!;
    const purpose = validatedData.purpose;

    const genericMessage =
      "If an account is associated with this number, a WhatsApp OTP has been sent.";

    if (purpose === "register") {
      const challengeId = validatedData.challengeId!;
      const pending = await PendingPhoneRegistration.findOne({
        challengeId,
        phone: canonicalPhone,
        expiresAt: { $gt: new Date() },
      });
      if (!pending) {
        return res.status(200).json({ success: true, message: genericMessage });
      }
      const existingUser = await User.findOne({ phone: { $in: phoneLookupCandidates(canonicalPhone) } }).select("_id").lean();
      if (existingUser) {
        return res.status(200).json({ success: true, message: genericMessage });
      }
      await acquireOtpCooldown(canonicalPhone, purpose);
      try {
        await issueAndSendPhoneOtp({
          phone: canonicalPhone,
          purpose: "register",
          challengeId,
        });
      } catch (sendErr) {
        console.warn("[OTP] Register send error suppressed for generic response:", sendErr);
      }
      return res.status(200).json({ success: true, message: genericMessage });
    }

    // For login / password_reset: require an active CUSTOMER with an ALREADY VERIFIED phone
    const matches = await User.find({ phone: { $in: phoneLookupCandidates(canonicalPhone) } }).limit(2);
    if (matches.length !== 1) {
      return res.status(200).json({ success: true, message: genericMessage });
    }
    const user = matches[0];

    if (
      user.status !== UserStatus.ACTIVE ||
      user.role !== UserRole.CUSTOMER ||
      user.phoneVerified !== true
    ) {
      return res.status(200).json({ success: true, message: genericMessage });
    }

    // Acquire cooldown only after confirming eligibility so attackers cannot DoS arbitrary numbers
    await acquireOtpCooldown(canonicalPhone, purpose);

    try {
      await issueAndSendPhoneOtp({
        phone: canonicalPhone,
        purpose,
        challengeId: crypto.randomBytes(16).toString("hex"),
        userId: user._id as mongoose.Types.ObjectId,
        expectedAccountState: getAccountStateSnapshot(user),
      });
    } catch (sendErr) {
      console.warn("[OTP] Login/reset send error suppressed for generic response:", sendErr);
    }

    res.status(200).json({
      success: true,
      message: genericMessage,
    });
  } catch (error) {
    next(error);
  }
};

export const verifyPhoneOtp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validatedData = verifyPhoneOtpSchema.parse(req.body);
    const canonicalPhone = normalizeIndianPhone(validatedData.phone)!;
    const challengeId = validatedData.challengeId;

    const pending = await PendingPhoneRegistration.findOne({
      challengeId,
      phone: canonicalPhone,
      expiresAt: { $gt: new Date() },
    });
    if (!pending) {
      return next(
        new AppError("Invalid or expired registration challenge. Please register again.", 400, "INVALID_OTP")
      );
    }

    await verifyAndConsumePhoneOtp({
      canonicalPhone,
      otp: validatedData.otp,
      purpose: "register",
      expectedChallengeId: challengeId,
    });

    const claimedPending = await PendingPhoneRegistration.findOneAndDelete({
      _id: pending._id,
      challengeId,
      phone: canonicalPhone,
      expiresAt: { $gt: new Date() },
    });
    if (!claimedPending) {
      return next(
        new AppError("Registration challenge has already been completed or expired.", 400, "INVALID_OTP")
      );
    }

    const existingUser = await User.findOne({ phone: { $in: phoneLookupCandidates(canonicalPhone) } }).select("_id").lean();
    if (existingUser) {
      return next(
        new AppError("This mobile number is already registered.", 409, "PHONE_ALREADY_EXISTS")
      );
    }

    const newUser = await User.create({
      name: claimedPending.name,
      phone: canonicalPhone,
      ...(claimedPending.passwordHash ? { passwordHash: claimedPending.passwordHash } : {}),
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: false,
      phoneVerified: true,
      failedLoginAttempts: 0,
      tokenVersion: 0,
    });

    await issueLoginSession(newUser, req, res, { phoneVerified: true });
  } catch (error) {
    next(error);
  }
};

const RECENT_AUTH_WINDOW_SECONDS = 15 * 60;

const assertRecentAuth = (req: Request, message: string) => {
  const authTime = (req as any).user?.authTime;
  if (typeof authTime !== "number" || Math.floor(Date.now() / 1000) - authTime > RECENT_AUTH_WINDOW_SECONDS) {
    throw new AppError(message, 401, "RECENT_AUTH_REQUIRED");
  }
};

export const sendEnrollPhoneOtp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return next(new AppError("Not authenticated", 401, "UNAUTHORIZED"));
    }

    const validatedData = enrollPhoneSendOtpSchema.parse(req.body);
    const canonicalPhone = normalizeIndianPhone(validatedData.phone)!;

    const user = await User.findById(userId);
    if (!user || user.status !== UserStatus.ACTIVE) {
      return next(new AppError("User not found", 404, "NOT_FOUND"));
    }
    if (user.role !== UserRole.CUSTOMER) {
      return next(
        new AppError("Customer phone enrollment is not available for privileged accounts.", 403, "FORBIDDEN")
      );
    }
    const hasUnverifiedRealEmail = Boolean(
      user.email && !user.email.toLowerCase().endsWith(".local") && !user.emailVerified
    );
    if (hasUnverifiedRealEmail) {
      return next(
        new AppError(
          "Please verify your email address before linking a mobile number.",
          403,
          "EMAIL_VERIFICATION_REQUIRED"
        )
      );
    }

    assertRecentAuth(
      req,
      "For your security, please sign in again before linking or changing your mobile number."
    );

    const conflict = await User.findOne({
      phone: { $in: phoneLookupCandidates(canonicalPhone) },
      _id: { $ne: user._id },
    });
    if (conflict) {
      return next(
        new AppError("This mobile number is already linked to another account", 409, "PHONE_ALREADY_EXISTS")
      );
    }

    await acquireOtpCooldown(canonicalPhone, "phone_verify");

    await issueAndSendPhoneOtp({
      phone: canonicalPhone,
      purpose: "phone_verify",
      challengeId: crypto.randomBytes(16).toString("hex"),
      userId: user._id as mongoose.Types.ObjectId,
      expectedAccountState: getAccountStateSnapshot(user),
    });

    res.status(200).json({
      success: true,
      message: "WhatsApp verification OTP sent.",
    });
  } catch (error) {
    next(error);
  }
};

export const verifyEnrollPhoneOtp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return next(new AppError("Not authenticated", 401, "UNAUTHORIZED"));
    }

    const validatedData = enrollPhoneVerifyOtpSchema.parse(req.body);
    const canonicalPhone = normalizeIndianPhone(validatedData.phone)!;

    const user = await User.findById(userId);
    if (!user || user.status !== UserStatus.ACTIVE) {
      return next(new AppError("User not found", 404, "NOT_FOUND"));
    }
    if (user.role !== UserRole.CUSTOMER) {
      return next(
        new AppError("Customer phone enrollment is not available for privileged accounts.", 403, "FORBIDDEN")
      );
    }
    const hasUnverifiedRealEmail = Boolean(
      user.email && !user.email.toLowerCase().endsWith(".local") && !user.emailVerified
    );
    if (hasUnverifiedRealEmail) {
      return next(
        new AppError(
          "Please verify your email address before linking a mobile number.",
          403,
          "EMAIL_VERIFICATION_REQUIRED"
        )
      );
    }

    assertRecentAuth(
      req,
      "For your security, please sign in again before linking or changing your mobile number."
    );

    await verifyAndConsumePhoneOtp({
      canonicalPhone,
      otp: validatedData.otp,
      purpose: "phone_verify",
      expectedUserId: user._id as mongoose.Types.ObjectId,
      expectedAccountState: getAccountStateSnapshot(user),
    });

    const conflict = await User.findOne({
      phone: { $in: phoneLookupCandidates(canonicalPhone) },
      _id: { $ne: user._id },
    });
    if (conflict) {
      return next(
        new AppError("This mobile number is already linked to another account", 409, "PHONE_ALREADY_EXISTS")
      );
    }

    const updatedUser = await User.findOneAndUpdate(
      {
        _id: user._id,
        status: UserStatus.ACTIVE,
        role: UserRole.CUSTOMER,
        tokenVersion: user.tokenVersion ?? 0,
        phoneVerified: Boolean(user.phoneVerified),
        ...(user.phone
          ? { phone: user.phone }
          : { $or: [{ phone: { $exists: false } }, { phone: null }, { phone: "" }] }),
      },
      {
        $set: { phone: canonicalPhone, phoneVerified: true },
        $inc: { tokenVersion: 1 },
      },
      { returnDocument: "after" }
    );

    if (!updatedUser) {
      return next(
        new AppError("Account state changed during verification. Please try again.", 409, "CONCURRENT_STATE_CHANGE")
      );
    }

    // H-03: Revoke other sessions and re-issue only the current session
    await Session.updateMany(
      { userId: updatedUser._id, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } }
    );
    const authTime =
      typeof (req as any).user?.authTime === "number"
        ? (req as any).user.authTime
        : Math.floor(Date.now() / 1000);
    const { accessToken, refreshToken } = generateTokens(
      updatedUser._id.toString(),
      updatedUser.role,
      updatedUser.tokenVersion ?? 0,
      authTime
    );
    await createRefreshSession(
      updatedUser._id,
      refreshToken,
      undefined,
      req,
      updatedUser.tokenVersion ?? 0,
      authTime
    );
    res.cookie("accessToken", accessToken, accessTokenCookieOptions);
    res.cookie("refreshToken", refreshToken, refreshTokenCookieOptions);

    res.status(200).json({
      success: true,
      message: "Mobile number verified and linked to your account.",
      data: {
        phone: canonicalPhone,
        phoneVerified: true,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const loginWithOtp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validatedData = loginOtpSchema.parse(req.body);
    const canonicalPhone = normalizeIndianPhone(validatedData.phone)!;

    const user = await findUniqueUserByPhone(canonicalPhone);

    // Require active CUSTOMER with an ALREADY VERIFIED phone number
    if (
      !user ||
      user.status !== UserStatus.ACTIVE ||
      user.role !== UserRole.CUSTOMER ||
      user.phoneVerified !== true
    ) {
      return next(new AppError("Invalid or expired OTP.", 401, "INVALID_CREDENTIALS"));
    }

    if (user.lockedUntil && new Date(user.lockedUntil) > new Date()) {
      return next(
        new AppError(
          "Invalid or expired OTP.",
          401,
          "INVALID_CREDENTIALS"
        )
      );
    }

    await verifyAndConsumePhoneOtp({
      canonicalPhone,
      otp: validatedData.otp,
      purpose: "login",
      expectedUserId: user._id as mongoose.Types.ObjectId,
      expectedAccountState: getAccountStateSnapshot(user),
      onFailedAttempt: async () => {
        const updatedUser = await User.findOneAndUpdate(
          { _id: user._id },
          { $inc: { failedLoginAttempts: 1 } },
          { returnDocument: "after" }
        );
        if (updatedUser && (updatedUser.failedLoginAttempts || 0) >= 5) {
          const lockDurationMs = (updatedUser.failedLoginAttempts || 0) >= 10 ? 60 * 60 * 1000 : 30 * 60 * 1000;
          await User.updateOne(
            { _id: user._id },
            { $set: { lockedUntil: new Date(Date.now() + lockDurationMs) } }
          );
        }
      },
    });

    const verifiedLoginUser = await User.findOneAndUpdate(
      {
        _id: user._id,
        status: UserStatus.ACTIVE,
        role: UserRole.CUSTOMER,
        phone: user.phone,
        phoneVerified: true,
        tokenVersion: user.tokenVersion ?? 0,
        $or: [
          { lockedUntil: { $exists: false } },
          { lockedUntil: null },
          { lockedUntil: { $lte: new Date() } },
        ],
      },
      {
        $set: { failedLoginAttempts: 0, lastLoginAt: new Date() },
        $unset: { lockedUntil: 1 },
      },
      { returnDocument: "after" }
    );

    if (!verifiedLoginUser) {
      return next(
        new AppError("Account state changed during verification. Please try again.", 409, "CONCURRENT_STATE_CHANGE")
      );
    }

    await issueLoginSession(verifiedLoginUser, req, res);
  } catch (error) {
    next(error);
  }
};

export const resetPasswordWithPhoneOtp = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const validatedData = phoneResetPasswordSchema.parse(req.body);
    const canonicalPhone = normalizeIndianPhone(validatedData.phone)!;

    if (await checkPwnedPassword(validatedData.newPassword)) {
      return next(
        new AppError(
          "This password has appeared in a known data breach. Please choose a more secure password.",
          400,
          "COMPROMISED_PASSWORD"
        )
      );
    }

    const user = await findUniqueUserByPhone(canonicalPhone);
    if (
      !user ||
      user.status !== UserStatus.ACTIVE ||
      user.role !== UserRole.CUSTOMER ||
      user.phoneVerified !== true
    ) {
      return next(new AppError("Invalid or expired OTP.", 400, "INVALID_OTP"));
    }

    await verifyAndConsumePhoneOtp({
      canonicalPhone,
      otp: validatedData.otp,
      purpose: "password_reset",
      expectedUserId: user._id as mongoose.Types.ObjectId,
      expectedAccountState: getAccountStateSnapshot(user),
    });

    const salt = await bcrypt.genSalt(12);
    const newPasswordHash = await bcrypt.hash(validatedData.newPassword, salt);

    const updatedUser = await User.findOneAndUpdate(
      {
        _id: user._id,
        status: UserStatus.ACTIVE,
        role: UserRole.CUSTOMER,
        phone: user.phone,
        phoneVerified: true,
        tokenVersion: user.tokenVersion ?? 0,
      },
      {
        $set: { passwordHash: newPasswordHash, failedLoginAttempts: 0 },
        $unset: { lockedUntil: 1 },
        $inc: { tokenVersion: 1 },
      },
      { returnDocument: "after" }
    );

    if (!updatedUser) {
      return next(
        new AppError("Account state changed during password reset. Please request a new OTP.", 409, "CONCURRENT_STATE_CHANGE")
      );
    }

    await Session.updateMany(
      { userId: updatedUser._id, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } }
    );

    res.status(200).json({
      success: true,
      message: "Password reset successful. Please login again.",
    });
  } catch (error) {
    next(error);
  }
};

export const sendSetPasswordOtp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return next(new AppError("Not authenticated", 401, "UNAUTHORIZED"));
    }

    const validatedData = setPasswordSendOtpSchema.parse(req.body);
    const canonicalPhone = normalizeIndianPhone(validatedData.phone)!;

    const user = await User.findById(userId);
    if (!user || user.status !== UserStatus.ACTIVE) {
      return next(new AppError("User not found", 404, "NOT_FOUND"));
    }
    if (user.role !== UserRole.CUSTOMER) {
      return next(
        new AppError("Customer password setup via OTP is not available for privileged accounts.", 403, "FORBIDDEN")
      );
    }

    assertRecentAuth(
      req,
      "For your security, please sign in again before setting a password."
    );

    if (user.passwordHash) {
      return next(
        new AppError(
          "Password is already set on this account. Use forgot password to change it.",
          400,
          "PASSWORD_ALREADY_SET"
        )
      );
    }

    const existingNormalized = user.phone ? normalizeIndianPhone(user.phone) : null;
    if (existingNormalized) {
      if (existingNormalized !== canonicalPhone) {
        return next(
          new AppError("Phone number does not match your account.", 400, "PHONE_MISMATCH")
        );
      }
    } else {
      const conflict = await User.findOne({
        phone: { $in: phoneLookupCandidates(canonicalPhone) },
        _id: { $ne: user._id },
      });
      if (conflict) {
        return next(
          new AppError(
            "This mobile number is already linked to another account",
            409,
            "PHONE_ALREADY_EXISTS"
          )
        );
      }
    }

    await acquireOtpCooldown(canonicalPhone, "set_password");

    await issueAndSendPhoneOtp({
      phone: canonicalPhone,
      purpose: "set_password",
      challengeId: crypto.randomBytes(16).toString("hex"),
      userId: user._id as mongoose.Types.ObjectId,
      expectedAccountState: getAccountStateSnapshot(user),
    });

    res.status(200).json({
      success: true,
      message: "WhatsApp verification OTP sent.",
    });
  } catch (error) {
    next(error);
  }
};

export const setPassword = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return next(new AppError("Not authenticated", 401, "UNAUTHORIZED"));
    }

    const validatedData = setPasswordSchema.parse(req.body);
    const canonicalPhone = normalizeIndianPhone(validatedData.phone)!;

    const user = await User.findById(userId);
    if (!user || user.status !== UserStatus.ACTIVE) {
      return next(new AppError("User not found", 404, "NOT_FOUND"));
    }
    if (user.role !== UserRole.CUSTOMER) {
      return next(
        new AppError("Customer password setup via OTP is not available for privileged accounts.", 403, "FORBIDDEN")
      );
    }

    assertRecentAuth(
      req,
      "For your security, please sign in again before setting a password."
    );

    if (user.passwordHash) {
      return next(
        new AppError(
          "Password is already set on this account. Use forgot password to change it.",
          400,
          "PASSWORD_ALREADY_SET"
        )
      );
    }

    const existingNormalized = user.phone ? normalizeIndianPhone(user.phone) : null;
    if (existingNormalized) {
      if (existingNormalized !== canonicalPhone) {
        return next(
          new AppError("Phone number does not match your account.", 400, "PHONE_MISMATCH")
        );
      }
    } else {
      const conflict = await User.findOne({
        phone: { $in: phoneLookupCandidates(canonicalPhone) },
        _id: { $ne: user._id },
      });
      if (conflict) {
        return next(
          new AppError(
            "This mobile number is already linked to another account",
            409,
            "PHONE_ALREADY_EXISTS"
          )
        );
      }
    }

    if (await checkPwnedPassword(validatedData.newPassword)) {
      return next(
        new AppError(
          "This password has appeared in a known data breach. Please choose a more secure password.",
          400,
          "COMPROMISED_PASSWORD"
        )
      );
    }

    await verifyAndConsumePhoneOtp({
      canonicalPhone,
      otp: validatedData.otp,
      purpose: "set_password",
      expectedUserId: user._id as mongoose.Types.ObjectId,
      expectedAccountState: getAccountStateSnapshot(user),
    });

    const salt = await bcrypt.genSalt(12);
    const newPasswordHash = await bcrypt.hash(validatedData.newPassword, salt);

    const updatedUser = await User.findOneAndUpdate(
      {
        _id: user._id,
        status: UserStatus.ACTIVE,
        role: UserRole.CUSTOMER,
        tokenVersion: user.tokenVersion ?? 0,
        $or: [{ passwordHash: { $exists: false } }, { passwordHash: null }, { passwordHash: "" }],
        ...(user.phone
          ? { phone: user.phone }
          : { $or: [{ phone: { $exists: false } }, { phone: null }, { phone: "" }] }),
      },
      {
        $set: {
          passwordHash: newPasswordHash,
          phone: canonicalPhone,
          phoneVerified: true,
        },
        $inc: { tokenVersion: 1 },
      },
      { returnDocument: "after" }
    );

    if (!updatedUser) {
      return next(
        new AppError("Account state changed during verification. Please try again.", 409, "CONCURRENT_STATE_CHANGE")
      );
    }

    // H-03: Revoke other sessions and re-issue only the current session
    await Session.updateMany(
      { userId: updatedUser._id, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } }
    );
    const authTime =
      typeof (req as any).user?.authTime === "number"
        ? (req as any).user.authTime
        : Math.floor(Date.now() / 1000);
    const { accessToken, refreshToken } = generateTokens(
      updatedUser._id.toString(),
      updatedUser.role,
      updatedUser.tokenVersion ?? 0,
      authTime
    );
    await createRefreshSession(
      updatedUser._id,
      refreshToken,
      undefined,
      req,
      updatedUser.tokenVersion ?? 0,
      authTime
    );
    res.cookie("accessToken", accessToken, accessTokenCookieOptions);
    res.cookie("refreshToken", refreshToken, refreshTokenCookieOptions);

    res.status(200).json({
      success: true,
      message: "Password set successfully.",
      data: {
        hasPassword: true,
        phoneVerified: true,
      },
    });
  } catch (error) {
    next(error);
  }
};
