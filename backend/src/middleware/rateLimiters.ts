import crypto from "crypto";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { getRateLimitStore } from "./rateLimitStore";
import { normalizeIndianPhone } from "../utils/phone";

const hashAccountKey = (value: string): string =>
  crypto.createHash("sha256").update(value).digest("hex").slice(0, 32);

const rateLimitResponse = (message: string) => ({
  success: false,
  message,
  code: "RATE_LIMIT_EXCEEDED",
  errors: [],
});

const normalizeEmailKey = (value: unknown): string =>
  typeof value === "string" ? value.trim().toLowerCase() : "";

const normalizeLoginKey = (body: Record<string, unknown> | undefined): string => {
  const raw = body?.identifier ?? body?.email ?? body?.phone;
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const phone = normalizeIndianPhone(trimmed);
  return phone ? `phone:${phone}` : trimmed.toLowerCase();
};

const normalizePhoneKey = (body: Record<string, unknown> | undefined): string => {
  const raw = body?.phone;
  if (typeof raw !== "string") return "";
  return normalizeIndianPhone(raw) || raw.trim();
};

// Login brute-force protection: 10 attempts / 15 min / IP (fail-closed on store error).
export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => process.env.NODE_ENV === "development" && process.env.DISABLE_RATE_LIMIT === "true",
  store: getRateLimitStore("login_ip", true),
  message: rateLimitResponse("Too many login attempts, please try again later."),
});

// Credential-stuffing protection: caps failed attempts per account so an
// attacker cannot rotate IPs to brute-force a single email indefinitely.
// Successful logins are not counted, so normal usage never triggers this.
export const loginAccountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  store: getRateLimitStore("login_account", true),
  keyGenerator: (req) => {
    const body = req.body as Record<string, unknown> | undefined;
    const accountKey = normalizeLoginKey(body);
    if (accountKey) {
      return `login:account:${hashAccountKey(accountKey)}`;
    }
    const rawIdentifier = body?.identifier ?? body?.email ?? body?.phone;
    if (typeof rawIdentifier === "string" && rawIdentifier.trim()) {
      return `login:account:${hashAccountKey(rawIdentifier.trim().replace(/\s+/g, "").toLowerCase())}`;
    }
    return `login:ip:${ipKeyGenerator(req.ip ?? "")}`;
  },
  message: rateLimitResponse(
    "Too many failed login attempts for this account, please try again later."
  ),
});

// Registration abuse protection: 5 accounts / hour / IP (fail-closed).
export const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => process.env.NODE_ENV === "development" && process.env.DISABLE_RATE_LIMIT === "true",
  store: getRateLimitStore("register_ip", true),
  message: rateLimitResponse(
    "Too many accounts created from this network, please try again later."
  ),
});

// Email verification OTP attempts: 15 attempts / 15 min per IP (fail-closed)
export const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  store: getRateLimitStore("verify_ip", true),
  message: rateLimitResponse("Too many verification attempts, please try again later."),
});

// Per-account email verification attempt cap: 5 failed attempts / 15 min (fail-closed)
export const verifyAccountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  store: getRateLimitStore("verify_account", true),
  keyGenerator: (req) => {
    const body = req.body as Record<string, unknown> | undefined;
    const rawIdentifier = body?.identifier ?? body?.email;
    const email = normalizeEmailKey(rawIdentifier);
    if (email) {
      return `verify:account:${hashAccountKey(email)}`;
    }
    if (typeof rawIdentifier === "string" && rawIdentifier.trim()) {
      return `verify:account:${hashAccountKey(rawIdentifier.trim().replace(/\s+/g, "").toLowerCase())}`;
    }
    return `verify:ip:${ipKeyGenerator(req.ip ?? "")}`;
  },
  message: rateLimitResponse(
    "Too many failed verification attempts for this account, please try again later."
  ),
});

// Password reset requests: 3 per hour per IP (fail-closed)
export const forgotPasswordLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  store: getRateLimitStore("password_forgot_ip", true),
  message: rateLimitResponse("Too many password reset requests, please try again later."),
});

// Password reset token submission: 10 per hour per IP (fail-closed)
export const resetPasswordLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  store: getRateLimitStore("password_reset_ip", true),
  message: rateLimitResponse("Too many password reset attempts, please try again later."),
});

// Phone OTP send protection: 20 requests / 15 min / IP (fail-closed)
export const phoneOtpSendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => process.env.NODE_ENV === "development" && process.env.DISABLE_RATE_LIMIT === "true",
  store: getRateLimitStore("phone_otp_send_ip", true),
  message: rateLimitResponse("Too many OTP requests, please try again later."),
});

// Per-phone OTP send protection: 5 requests / 15 min / phone (fail-closed)
export const phoneOtpSendAccountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => process.env.NODE_ENV === "development" && process.env.DISABLE_RATE_LIMIT === "true",
  store: getRateLimitStore("phone_otp_send_account", true),
  keyGenerator: (req) => {
    const phone = normalizePhoneKey(req.body as Record<string, unknown> | undefined);
    if (phone) {
      return `phone_otp_send:${hashAccountKey(phone)}`;
    }
    return `phone_otp_send:ip:${ipKeyGenerator(req.ip ?? "")}`;
  },
  message: rateLimitResponse("Too many OTP requests for this number, please try again later."),
});

// Per-phone OTP verification attempt cap: 5 failed attempts / 15 min (fail-closed)
export const verifyPhoneAccountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  store: getRateLimitStore("verify_phone_account", true),
  keyGenerator: (req) => {
    const phone = normalizePhoneKey(req.body as Record<string, unknown> | undefined);
    if (phone) {
      return `verify_phone:${hashAccountKey(phone)}`;
    }
    return `verify_phone:ip:${ipKeyGenerator(req.ip ?? "")}`;
  },
  message: rateLimitResponse(
    "Too many failed verification attempts for this phone number, please try again later."
  ),
});

// Backward-compatible alias
export const passwordResetLimiter = forgotPasswordLimiter;

// Refresh limiter: 240 / hour / IP (fail-closed)
export const refreshLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 240,
  standardHeaders: true,
  legacyHeaders: false,
  store: getRateLimitStore("refresh_ip", true),
  message: rateLimitResponse("Too many refresh attempts, please try again later."),
});

// Logout limiter: 30 / 15 min / IP (fail-closed)
export const logoutLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  store: getRateLimitStore("logout_ip", true),
  message: rateLimitResponse("Too many logout attempts, please try again later."),
});

// L3: Global rate limit for API endpoints (~300 requests / 15 min / IP, fail-closed)
export const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    // Local load-test bypass — ONLY when explicitly enabled with NODE_ENV=development in local .env.
    // Never set DISABLE_RATE_LIMIT=true on Render/production.
    if (process.env.NODE_ENV === "development" && process.env.DISABLE_RATE_LIMIT === "true") return true;
    const url = req.originalUrl || req.url || '';
    if (
      url.includes('/orders/poll') ||
      url.startsWith('/api/health') ||
      url.startsWith('/health') ||
      url.startsWith('/api/catalog') ||
      url.startsWith('/api/store-settings')
    ) {
      return true;
    }
    return false;
  },
  store: getRateLimitStore("global_api", true),
  message: rateLimitResponse("Too many requests from this network, please try again later."),
});

// L3: Catalog read limiter — public, read-only, cache-served endpoints
// (/api/catalog/*: 2000 requests / 15 min / IP, fail-closed).
// Catalog reads are cheap (~1-2ms cache hits) and public, so they get a
// higher cap than the global 300 — a shared IP (college WiFi, office NAT)
// must not block legitimate browsing. Sensitive endpoints keep their own
// strict limiters and are unaffected.
export const catalogLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 2000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => process.env.NODE_ENV === "development" && process.env.DISABLE_RATE_LIMIT === "true",
  store: getRateLimitStore("catalog_api", true),
  message: rateLimitResponse("Too many requests from this network, please try again later."),
});

// Rate limit for inbound webhooks (300 req / 15 min / IP, fail-closed).
// Legitimate webhook volume is tiny (a few per day), but carrier bursts
// (many shipment updates at once) must not be dropped — 300 gives ample
// headroom while stopping floods. Webhooks bypass globalLimiter (mounted
// before it), so they need their own limiter.
export const webhookLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => process.env.NODE_ENV === "development" && process.env.DISABLE_RATE_LIMIT === "true",
  store: getRateLimitStore("webhook_ip", true),
  message: rateLimitResponse("Too many webhook requests, please try again later."),
});

// Rate limit for sensitive order creation (20 req / 15 min, fail-closed) with shared store
export const orderLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => process.env.NODE_ENV === "development" && process.env.DISABLE_RATE_LIMIT === "true",
  store: getRateLimitStore("order_create", true),
  message: rateLimitResponse("Too many order creation requests, please try again later."),
});

// Rate limit for payment initialization & verification (30 req / 15 min, fail-closed) with shared store
export const paymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => process.env.NODE_ENV === "development" && process.env.DISABLE_RATE_LIMIT === "true",
  store: getRateLimitStore("payment_op", true),
  message: rateLimitResponse("Too many payment operations, please try again later."),
});

// Rate limit for admin refunds (15 req / 15 min, fail-closed) with shared store
export const refundLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  store: getRateLimitStore("refund_op", true),
  message: rateLimitResponse("Too many refund operations requested, please try again later."),
});

// Rate limit for return submissions and workflow updates (20 req / 15 min, fail-closed) with shared store
export const returnLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  store: getRateLimitStore("return_op", true),
  message: rateLimitResponse("Too many return operations, please try again later."),
});

// Rate limit for stock adjustments (30 req / 15 min, fail-closed) with shared store
export const inventoryLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  store: getRateLimitStore("inventory_op", true),
  message: rateLimitResponse("Too many inventory adjustment operations, please try again later."),
});

// Rate limit for public order tracking lookups (60 req / 15 min per IP, fail-closed)
export const trackOrderLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  store: getRateLimitStore("track_order", true),
  message: rateLimitResponse("Too many tracking requests from this network, please try again later."),
});
