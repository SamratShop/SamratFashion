import { User } from "../models/User";
import { PhoneOtpToken } from "../models/PhoneOtpToken";
import { PendingPhoneRegistration } from "../models/PendingPhoneRegistration";
import { PhoneOtpCooldown } from "../models/PhoneOtpCooldown";

interface IndexDoc {
  name?: string;
  key?: Record<string, unknown>;
  unique?: boolean;
  sparse?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
}

const hasUniqueConstraint = (idx: IndexDoc): boolean => Boolean(idx.unique);

const isOptionalEmailSafe = (idx: IndexDoc): boolean =>
  Boolean(idx.sparse || idx.partialFilterExpression);

const matchesKey = (idx: IndexDoc, expectedKeys: string[]): boolean => {
  if (!idx.key) return false;
  const actualKeys = Object.keys(idx.key);
  if (actualKeys.length !== expectedKeys.length) return false;
  return expectedKeys.every((k, i) => actualKeys[i] === k);
};

/**
 * Verifies that all security-critical indexes required for WhatsApp OTP
 * authentication are present before OTP activation. Fails closed if any
 * required unique or TTL index is missing or unsafe.
 */
export async function verifyOtpRequiredIndexes(): Promise<void> {
  const missing: string[] = [];

  const userIndexes = (await User.collection.indexes().catch(() => [])) as IndexDoc[];
  const emailIdx = userIndexes.find((idx) => matchesKey(idx, ["email"]));
  if (!emailIdx || !hasUniqueConstraint(emailIdx) || !isOptionalEmailSafe(emailIdx)) {
    missing.push("users.email (unique + sparse/partialFilterExpression)");
  }

  const phoneIdx = userIndexes.find((idx) => matchesKey(idx, ["phone"]));
  if (!phoneIdx || !hasUniqueConstraint(phoneIdx) || !isOptionalEmailSafe(phoneIdx)) {
    missing.push("users.phone (unique + sparse/partialFilterExpression)");
  }

  const otpIndexes = (await PhoneOtpToken.collection.indexes().catch(() => [])) as IndexDoc[];
  const otpTtl = otpIndexes.find(
    (idx) => matchesKey(idx, ["expiresAt"]) && idx.expireAfterSeconds === 0
  );
  if (!otpTtl) {
    missing.push("phoneotptokens.expiresAt (TTL expireAfterSeconds: 0)");
  }
  const otpLookup = otpIndexes.find((idx) => matchesKey(idx, ["phone", "purpose", "createdAt"]));
  if (!otpLookup) {
    missing.push("phoneotptokens.{phone,purpose,createdAt}");
  }

  const pendingIndexes = (await PendingPhoneRegistration.collection
    .indexes()
    .catch(() => [])) as IndexDoc[];
  const pendingChallenge = pendingIndexes.find(
    (idx) => matchesKey(idx, ["challengeId"]) && hasUniqueConstraint(idx)
  );
  if (!pendingChallenge) {
    missing.push("pendingphoneregistrations.challengeId (unique)");
  }
  const pendingTtl = pendingIndexes.find(
    (idx) => matchesKey(idx, ["expiresAt"]) && idx.expireAfterSeconds === 0
  );
  if (!pendingTtl) {
    missing.push("pendingphoneregistrations.expiresAt (TTL expireAfterSeconds: 0)");
  }

  const cooldownIndexes = (await PhoneOtpCooldown.collection
    .indexes()
    .catch(() => [])) as IndexDoc[];
  const cooldownKey = cooldownIndexes.find(
    (idx) => matchesKey(idx, ["key"]) && hasUniqueConstraint(idx)
  );
  if (!cooldownKey) {
    missing.push("phoneotpcooldowns.key (unique)");
  }
  const cooldownTtl = cooldownIndexes.find(
    (idx) => matchesKey(idx, ["expiresAt"]) && idx.expireAfterSeconds === 0
  );
  if (!cooldownTtl) {
    missing.push("phoneotpcooldowns.expiresAt (TTL expireAfterSeconds: 0)");
  }

  if (missing.length > 0) {
    throw new Error(
      `OTP_INDEX_PREFLIGHT_FAILED: Missing or unsafe required indexes for WhatsApp OTP activation: ${missing.join(", ")}`
    );
  }
}
