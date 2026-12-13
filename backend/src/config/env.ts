export const getJwtAccessSecret = (): string => {
  if (!process.env.JWT_ACCESS_SECRET) {
    console.error("FATAL ERROR: JWT_ACCESS_SECRET environment variable is missing.");
    throw new Error("FATAL ERROR: JWT_ACCESS_SECRET environment variable is missing.");
  }
  return process.env.JWT_ACCESS_SECRET;
};

export const getJwtRefreshSecret = (): string => {
  if (!process.env.JWT_REFRESH_SECRET) {
    console.error("FATAL ERROR: JWT_REFRESH_SECRET environment variable is missing.");
    throw new Error("FATAL ERROR: JWT_REFRESH_SECRET environment variable is missing.");
  }
  return process.env.JWT_REFRESH_SECRET;
};

export const validateMandatorySecrets = (): void => {
  getJwtAccessSecret();
  getJwtRefreshSecret();
};

import { isCustomDesignEnabled, isWhatsAppOtpEnabled } from "./features";

/**
 * Fail-closed environment check:
 * Treat any NODE_ENV other than explicit 'development' or 'test' as strict.
 * An empty, undefined, misspelled ('prod'), or unknown NODE_ENV must always enforce
 * production-level security constraints.
 */
export const isStrictProductionOrStaging = (): boolean => {
  const env = (process.env.NODE_ENV || "").trim().toLowerCase();
  return env !== "development" && env !== "test";
};

export const validateProductionEnv = (): void => {
  validateMandatorySecrets();

  const isStrict = isStrictProductionOrStaging();

  if (isStrict) {
    // Forbid every mock switch in non-development environments.
    // Alert at boot time if any mock flag is set regardless of value.
    const mockFlags = [
      { name: "ALLOW_PAYMENT_MOCK", value: process.env.ALLOW_PAYMENT_MOCK },
      { name: "ALLOW_AUTH_MOCK", value: process.env.ALLOW_AUTH_MOCK },
      { name: "ALLOW_EMAIL_MOCK", value: process.env.ALLOW_EMAIL_MOCK },
      { name: "ALLOW_LOGISTICS_MOCK", value: process.env.ALLOW_LOGISTICS_MOCK },
      { name: "DISABLE_RATE_LIMIT", value: process.env.DISABLE_RATE_LIMIT },
    ];

    for (const flag of mockFlags) {
      if (flag.value !== undefined) {
        console.warn(
          `[SECURITY ALERT] Mock flag ${flag.name} is defined in non-development environment (${process.env.NODE_ENV || "unset"}).`
        );
      }
      if ((flag.value || "").toLowerCase() === "true") {
        console.error(
          `FATAL SECURITY ERROR: ${flag.name}=true is strictly forbidden in production, staging, and non-development environments.`
        );
        throw new Error(
          `SECURITY_CONFIG_ERROR: ${flag.name} is strictly forbidden in production and staging environments.`
        );
      }
    }

    // Custom Design/Custom Printing must stay disabled unless an explicit future release approval is present.
    if (isCustomDesignEnabled() && process.env.CUSTOM_DESIGN_RELEASE_APPROVED !== "true") {
      console.error("FATAL SECURITY ERROR: ENABLE_CUSTOM_DESIGN=true is forbidden in production and staging without CUSTOM_DESIGN_RELEASE_APPROVED=true.");
      throw new Error("SECURITY_CONFIG_ERROR: ENABLE_CUSTOM_DESIGN requires CUSTOM_DESIGN_RELEASE_APPROVED=true in production and staging environments.");
    }

    const missing: string[] = [];

    if (!process.env.JWT_ACCESS_SECRET) {
      missing.push("JWT_ACCESS_SECRET");
    } else if (process.env.JWT_ACCESS_SECRET.length < 32) {
      throw new Error("SECURITY_CONFIG_ERROR: JWT_ACCESS_SECRET must be at least 32 characters in production/staging environments.");
    }
    if (!process.env.JWT_REFRESH_SECRET) {
      missing.push("JWT_REFRESH_SECRET");
    } else if (process.env.JWT_REFRESH_SECRET.length < 32) {
      throw new Error("SECURITY_CONFIG_ERROR: JWT_REFRESH_SECRET must be at least 32 characters in production/staging environments.");
    }
    if (!process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID === "dummy_key" || process.env.RAZORPAY_KEY_ID.includes("dummy")) {
      missing.push("RAZORPAY_KEY_ID");
    } else if (!process.env.RAZORPAY_KEY_ID.startsWith("rzp_live_")) {
      throw new Error("SECURITY_CONFIG_ERROR: RAZORPAY_KEY_ID must use a live key (rzp_live_*) in production/staging environments (rzp_test_ and non-live keys are forbidden).");
    }
    if (!process.env.RAZORPAY_KEY_SECRET || process.env.RAZORPAY_KEY_SECRET === "dummy_secret") {
      missing.push("RAZORPAY_KEY_SECRET");
    }
    if (!process.env.RAZORPAY_WEBHOOK_SECRET) missing.push("RAZORPAY_WEBHOOK_SECRET");

    // Turnstile bot protection is mandatory in production/staging environments
    if (process.env.TURNSTILE_ENABLED !== "true") {
      console.error(
        "FATAL SECURITY ERROR: TURNSTILE_ENABLED=true is required in production and staging environments to protect against credential stuffing and brute force."
      );
      throw new Error("SECURITY_CONFIG_ERROR: TURNSTILE_ENABLED=true is required in production and staging environments.");
    }
    if (!process.env.TURNSTILE_SECRET_KEY) {
      missing.push("TURNSTILE_SECRET_KEY");
    }
    if (process.env.TURNSTILE_FAIL_OPEN === "true") {
      console.error("FATAL SECURITY ERROR: TURNSTILE_FAIL_OPEN=true is forbidden in production/staging environments.");
      throw new Error("SECURITY_CONFIG_ERROR: TURNSTILE_FAIL_OPEN=true is forbidden in production and staging environments.");
    }

    // Upstash Redis distributed rate-limiting store (N-H4)
    const upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
    const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
    if (!upstashUrl || upstashUrl.includes("your-database.upstash.io") || upstashUrl.includes("example.com")) {
      missing.push("UPSTASH_REDIS_REST_URL");
    }
    if (!upstashToken || upstashToken.includes("your_upstash_rest_token")) {
      missing.push("UPSTASH_REDIS_REST_TOKEN");
    }

    if (!process.env.MONGODB_URI && process.env.Mongodb_URI) {
      process.env.MONGODB_URI = process.env.Mongodb_URI;
    }
    if (!process.env.MONGODB_URI) missing.push("MONGODB_URI");
    if (!process.env.FRONTEND_URL || process.env.FRONTEND_URL.includes("localhost")) {
      missing.push("FRONTEND_URL");
    }
    if (!process.env.ALLOWED_ORIGINS || process.env.ALLOWED_ORIGINS.includes("localhost")) {
      missing.push("ALLOWED_ORIGINS");
    }
    if (!process.env.OPS_SECRET || process.env.OPS_SECRET.length < 16) {
      missing.push("OPS_SECRET (min 16 chars)");
    }
    const logisticsProvider = (process.env.LOGISTICS_PROVIDER || 'nimbuspost').toLowerCase();
    if (logisticsProvider === 'nimbuspost') {
      if (!process.env.NIMBUSPOST_API_KEY) missing.push("NIMBUSPOST_API_KEY");
      if (!process.env.NIMBUSPOST_API_SECRET) missing.push("NIMBUSPOST_API_SECRET");
      const webhookSecret = (process.env.NIMBUSPOST_WEBHOOK_SECRET || process.env.LOGISTICS_WEBHOOK_SECRET || '').trim();
      if (!webhookSecret || webhookSecret.includes('your_')) {
        missing.push("NIMBUSPOST_WEBHOOK_SECRET");
      }
    }
    const emailProvider = (process.env.EMAIL_PROVIDER || '').trim().toLowerCase();
    const allowedProdEmailProviders = ['brevo', 'smtp', 'resend'];
    if (!emailProvider || emailProvider === 'console') {
      missing.push("EMAIL_PROVIDER (required in production: 'brevo', 'smtp', or 'resend'; 'console' is forbidden)");
    } else if (!allowedProdEmailProviders.includes(emailProvider)) {
      missing.push(`EMAIL_PROVIDER '${emailProvider}' is unsupported in production (must be 'brevo', 'smtp', or 'resend')`);
    } else {
      if (!process.env.EMAIL_FROM || !process.env.EMAIL_FROM.includes('@')) {
        missing.push("EMAIL_FROM (valid sender email address required)");
      }
      if (emailProvider === 'brevo') {
        const brevoKey = process.env.BREVO_API_KEY || process.env.EMAIL_API_KEY;
        if (!brevoKey || brevoKey.includes('your_') || brevoKey === 'dummy_key') {
          missing.push("BREVO_API_KEY (or EMAIL_API_KEY)");
        }
        if (brevoKey?.startsWith('xsmtpsib-') && !process.env.SMTP_USER) {
          missing.push("SMTP_USER (required when using Brevo SMTP key starting with xsmtpsib-)");
        }
      } else if (emailProvider === 'smtp') {
        if (!process.env.SMTP_HOST) missing.push("SMTP_HOST");
        if (!process.env.SMTP_USER) missing.push("SMTP_USER");
        if (!process.env.SMTP_PASS) missing.push("SMTP_PASS");
      } else if (emailProvider === 'resend') {
        if (!process.env.EMAIL_API_KEY) missing.push("EMAIL_API_KEY");
      }
    }

    const imageProvider = (process.env.IMAGE_PROVIDER || '').trim().toLowerCase();
    if (!imageProvider || imageProvider === 'local') {
      missing.push("IMAGE_PROVIDER (must be 'cloudinary' or 'r2' in production/staging; local disk storage is ephemeral)");
    } else if (imageProvider === 'cloudinary') {
      if (!process.env.CLOUDINARY_CLOUD_NAME || process.env.CLOUDINARY_CLOUD_NAME.includes('your_')) {
        missing.push("CLOUDINARY_CLOUD_NAME");
      }
      if (!process.env.CLOUDINARY_API_KEY || process.env.CLOUDINARY_API_KEY.includes('your_')) {
        missing.push("CLOUDINARY_API_KEY");
      }
      if (!process.env.CLOUDINARY_API_SECRET || process.env.CLOUDINARY_API_SECRET.includes('your_')) {
        missing.push("CLOUDINARY_API_SECRET");
      }
    } else if (imageProvider === 'r2') {
      const r2AccountId = (process.env.R2_ACCOUNT_ID || '').trim();
      const r2AccessKey = (process.env.R2_ACCESS_KEY_ID || '').trim();
      const r2SecretKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
      const r2Bucket = (process.env.R2_BUCKET_NAME || '').trim();
      const r2PublicUrl = (process.env.R2_PUBLIC_URL || '').trim();

      if (!r2AccountId || r2AccountId.toLowerCase().includes('your_') || r2AccountId.toLowerCase().includes('example')) {
        missing.push("R2_ACCOUNT_ID");
      }
      if (!r2AccessKey || r2AccessKey.toLowerCase().includes('your_') || r2AccessKey.toLowerCase().includes('example')) {
        missing.push("R2_ACCESS_KEY_ID");
      }
      if (!r2SecretKey || r2SecretKey.toLowerCase().includes('your_') || r2SecretKey.toLowerCase().includes('example')) {
        missing.push("R2_SECRET_ACCESS_KEY");
      }
      if (!r2Bucket || r2Bucket.toLowerCase().includes('your_') || r2Bucket.toLowerCase().includes('example')) {
        missing.push("R2_BUCKET_NAME");
      }
      if (
        !r2PublicUrl ||
        !r2PublicUrl.startsWith('https://') ||
        r2PublicUrl.endsWith('/') ||
        r2PublicUrl.toLowerCase().includes('your_') ||
        r2PublicUrl.toLowerCase().includes('example')
      ) {
        missing.push("R2_PUBLIC_URL (must be https:// with no trailing slash)");
      }
    } else {
      missing.push(`IMAGE_PROVIDER '${imageProvider}' is unsupported in production (must be 'cloudinary' or 'r2')`);
    }

    const revalSecret = process.env.FRONTEND_REVALIDATE_SECRET?.trim();
    if (!revalSecret || revalSecret.includes("replace_with_random")) {
      missing.push("FRONTEND_REVALIDATE_SECRET");
    }

    if (isWhatsAppOtpEnabled()) {
      const waToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
      const waPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
      if (!waToken || waToken.includes("your_")) {
        missing.push("WHATSAPP_ACCESS_TOKEN");
      }
      if (!waPhoneId || waPhoneId.includes("your_")) {
        missing.push("WHATSAPP_PHONE_NUMBER_ID");
      }
    }

    if (missing.length > 0) {
      console.error(`FATAL ERROR: Missing required environment variables: ${missing.join(", ")}`);
      throw new Error(`CONFIG_ERROR: Missing required environment variables: ${missing.join(", ")}`);
    }
  }
};
