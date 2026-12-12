import { z } from "zod";
import crypto from "crypto";
import { normalizeIndianPhone } from "./phone";

const COMMON_PASSWORDS = new Set([
  "password", "password123", "password1", "password12", "pass1234",
  "qwerty123", "qwertyuiop", "12345678", "123456789", "1234567890",
  "admin123", "welcome123", "letmein123", "iloveyou123", "monkey123",
  "dragon123", "sunshine1", "master123", "samrat123", "fashion123",
  "charlie123", "football123", "shadow123", "trustno1", "superman1"
]);

export function isCommonPassword(pass: string): boolean {
  const normalized = pass.trim().toLowerCase();
  if (COMMON_PASSWORDS.has(normalized)) return true;
  if (/^(password|qwerty|admin|welcome|12345678)/i.test(normalized)) return true;
  return false;
}

export async function checkPwnedPassword(password: string): Promise<boolean> {
  try {
    const sha1 = crypto.createHash("sha1").update(password).digest("hex").toUpperCase();
    const prefix = sha1.slice(0, 5);
    const suffix = sha1.slice(5);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);

    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { "User-Agent": "VirasatClub-SecurityCheck" },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) return false;
    const text = await res.text();
    const lines = text.split("\n");
    for (const line of lines) {
      const [hashSuffix, countStr] = line.trim().split(":");
      if (hashSuffix === suffix) {
        const count = parseInt(countStr || "0", 10);
        return count > 0;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export const passwordSchema = z.string().min(8, "Password must be at least 8 characters long")
  .max(72, "Password must be at most 72 characters long") // bcrypt truncates past 72 bytes
  .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
  .regex(/[a-z]/, "Password must contain at least one lowercase letter")
  .regex(/[0-9]/, "Password must contain at least one number")
  .refine((val) => !isCommonPassword(val), {
    message: "This password is too common or easily guessable. Please choose a more secure password.",
  });

export function normalizePhoneInput(rawPhone: string): string | undefined {
  const trimmed = rawPhone.trim();
  if (!trimmed) return undefined;
  const sanitized = trimmed.replace(/[^\d+]/g, "");
  const digitsOnly = sanitized.replace(/\D/g, "");
  if (digitsOnly.length < 10 || digitsOnly.length > 13) {
    return undefined;
  }
  return sanitized;
}

export const registerSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
  email: z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z.string().email("Invalid email address").optional()
  ),
  phone: z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z
      .string()
      .optional()
      .refine((val) => !val || Boolean(normalizeIndianPhone(val)), {
        message: "Please enter a valid 10-digit Indian mobile number",
      })
  ),
  password: z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    passwordSchema.optional()
  ),
}).superRefine((data, ctx) => {
  const hasEmail = Boolean(data.email);
  const hasValidPhone = Boolean(data.phone && normalizeIndianPhone(data.phone));

  if (!hasEmail && !hasValidPhone) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Please enter either an email address or a mobile number",
      path: ["email"],
    });
  }

  if (!data.password && !hasValidPhone) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Password is required when no mobile number is provided",
      path: ["password"],
    });
  }
});

export const loginSchema = z.object({
  identifier: z.string().trim().min(1).optional(),
  email: z.string().trim().min(1).optional(),
  password: z.string().min(1, "Password is required"),
}).refine((data) => Boolean(data.identifier || data.email), {
  message: "Email or mobile number is required",
  path: ["identifier"],
});

const indianPhoneField = z
  .string()
  .trim()
  .refine((val) => Boolean(normalizeIndianPhone(val)), {
    message: "Please enter a valid 10-digit Indian mobile number",
  });

const sixDigitOtpField = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "Please enter a valid 6-digit OTP");

export const sendPhoneOtpSchema = z
  .object({
    phone: indianPhoneField,
    purpose: z.enum(["login", "password_reset", "register"]).default("login"),
    challengeId: z.string().trim().min(1).optional(),
  })
  .refine((data) => data.purpose !== "register" || Boolean(data.challengeId), {
    message: "Registration challenge ID is required",
    path: ["challengeId"],
  });

export const verifyPhoneOtpSchema = z.object({
  phone: indianPhoneField,
  otp: sixDigitOtpField,
  challengeId: z.string().trim().min(1, "Registration challenge ID is required"),
  purpose: z.literal("register").optional(),
});

export const enrollPhoneSendOtpSchema = z.object({
  phone: indianPhoneField,
});

export const enrollPhoneVerifyOtpSchema = z.object({
  phone: indianPhoneField,
  otp: sixDigitOtpField,
});

export const setPasswordSendOtpSchema = z.object({
  phone: indianPhoneField,
});

export const loginOtpSchema = z.object({
  phone: indianPhoneField,
  otp: sixDigitOtpField,
});

export const phoneResetPasswordSchema = z.object({
  phone: indianPhoneField,
  otp: sixDigitOtpField,
  newPassword: passwordSchema,
});

export const setPasswordSchema = z.object({
  phone: indianPhoneField,
  otp: sixDigitOtpField,
  newPassword: passwordSchema,
});

export const forgotPasswordSchema = z.object({
  email: z.string().email("Invalid email address"),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1, "Token is required"),
  newPassword: passwordSchema,
});

export const verifyEmailSchema = z.object({
  email: z.string().email("Invalid email address").optional(),
  otp: z.string().min(4, "Verification code is required").max(10).optional(),
  token: z.string().min(1, "Verification token is required").optional(),
}).refine((data) => Boolean((data.email && data.otp) || data.token), {
  message: "Either verification token or email and code must be provided",
  path: ["otp"],
});

export const resendVerificationSchema = z.object({
  email: z.string().email("Invalid email address"),
});

export const googleAuthSchema = z.object({
  credential: z.string().min(1, "Google credential or token is required").optional(),
  code: z.string().min(1).optional(),
  adminPassword: z.string().min(1, "Admin password is required for account linking").optional(),
  mockUser: z.object({
    email: z.string().email(),
    name: z.string().min(1),
    avatar: z.string().optional(),
    googleId: z.string().optional(),
  }).optional(),
}).refine((data) => Boolean(data.credential || data.code || data.mockUser), {
  message: "Either Google credential, code, or mockUser must be provided",
});
