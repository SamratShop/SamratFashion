import dotenv from "dotenv";
import path from "path";
import mongoose from "mongoose";
import { User } from "../models/User";
import { verifyOtpRequiredIndexes } from "../config/otpIndexes";
import { normalizeIndianPhone } from "../utils/phone";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dotenv.config({ path: path.resolve(process.cwd(), "../.env") });

interface AuditReport {
  timestamp: string;
  duplicateCanonicalPhones: Array<{ canonicalPhone: string; count: number; userIds: string[] }>;
  invalidOrMissingVerifiedPhones: Array<{ userId: string; rawPhone: string }>;
  emailNullOrEmptyCount: number;
  usersIndexes: Array<{ name?: string; key?: unknown; unique?: boolean; sparse?: boolean; partialFilterExpression?: unknown }>;
  otpIndexesReady: boolean;
  otpIndexesError?: string;
}

/**
 * Strictly read-only MongoDB audit script for WhatsApp OTP activation readiness.
 * Performs ZERO writes, ZERO document mutations, and ZERO index creations.
 */
async function runReadOnlyAudit() {
  const uri = process.env.MONGODB_URI || process.env.Mongodb_URI;
  if (!uri) {
    console.error("ERROR: MONGODB_URI is not set.");
    process.exit(1);
  }

  // Strictly read-only: disable Mongoose automatic index/collection creation before connecting
  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);

  await mongoose.connect(uri);
  try {
    const phoneOrVerifiedUsers = await User.find({
      $or: [{ phone: { $exists: true, $nin: [null, ""] } }, { phoneVerified: true }],
    })
      .select("_id phone phoneVerified")
      .lean();

    const byCanonical = new Map<string, string[]>();
    const invalidOrMissingVerifiedPhones: Array<{ userId: string; rawPhone: string }> = [];

    for (const u of phoneOrVerifiedUsers) {
      const raw = typeof u.phone === "string" ? u.phone : "";
      const canonical = raw ? normalizeIndianPhone(raw) : null;
      if (canonical) {
        const list = byCanonical.get(canonical) || [];
        list.push(String(u._id));
        byCanonical.set(canonical, list);
      } else if (u.phoneVerified) {
        invalidOrMissingVerifiedPhones.push({
          userId: String(u._id),
          rawPhone: raw || "<missing>",
        });
      }
    }

    const duplicateCanonicalPhones = Array.from(byCanonical.entries())
      .filter(([, ids]) => ids.length > 1)
      .map(([canonicalPhone, userIds]) => ({
        canonicalPhone,
        count: userIds.length,
        userIds,
      }));

    const emailNullOrEmptyCount = await User.countDocuments({
      $or: [{ email: null }, { email: "" }, { email: { $exists: false } }],
    });

    const rawIndexes = await User.collection.indexes();
    const usersIndexes = rawIndexes.map((idx) => ({
      name: idx.name,
      key: idx.key,
      unique: idx.unique,
      sparse: idx.sparse,
      partialFilterExpression: idx.partialFilterExpression,
    }));

    let otpIndexesReady = true;
    let otpIndexesError: string | undefined;
    try {
      await verifyOtpRequiredIndexes();
    } catch (err) {
      otpIndexesReady = false;
      otpIndexesError = err instanceof Error ? err.message : String(err);
    }

    const report: AuditReport = {
      timestamp: new Date().toISOString(),
      duplicateCanonicalPhones,
      invalidOrMissingVerifiedPhones,
      emailNullOrEmptyCount,
      usersIndexes,
      otpIndexesReady,
      otpIndexesError,
    };

    console.log("=== WHATSAPP OTP READ-ONLY MONGODB READINESS AUDIT ===");
    console.log(JSON.stringify(report, null, 2));

    const hasBlockers =
      duplicateCanonicalPhones.length > 0 ||
      invalidOrMissingVerifiedPhones.length > 0 ||
      !otpIndexesReady;

    if (hasBlockers) {
      console.log("\n[ACTION REQUIRED BEFORE ENABLING ENABLE_WHATSAPP_OTP=true]");
      console.log("1. Resolve any duplicateCanonicalPhones and invalidOrMissingVerifiedPhones.");
      console.log("2. Unset empty/null emails: db.users.updateMany({ email: { $in: [null, ''] } }, { $unset: { email: '' } })");
      console.log("3. Transition users.email_1 safely (keeping uniqueness active throughout):");
      console.log("   db.users.createIndex({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } }, name: 'email_1_partial' })");
      console.log("   db.users.dropIndex('email_1')");
      console.log("4. Ensure OTP collection TTL/unique indexes exist on phoneotptokens, pendingphoneregistrations, and phoneotpcooldowns.");
      process.exitCode = 2;
    } else {
      console.log("\n✅ Database is ready for WhatsApp OTP activation.");
    }
  } finally {
    await mongoose.disconnect();
  }
}

runReadOnlyAudit().catch((err) => {
  console.error("Audit failed:", err);
  process.exit(1);
});
