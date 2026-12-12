import express from "express";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import authRoutes from "../routes/authRoutes";
import { User, UserRole, UserStatus } from "../models/User";
import { Session } from "../models/Session";
import { AuditLog } from "../models/AuditLog";
import { PhoneOtpToken } from "../models/PhoneOtpToken";
import { PendingPhoneRegistration } from "../models/PendingPhoneRegistration";
import { PhoneOtpCooldown } from "../models/PhoneOtpCooldown";
import { otpService, WhatsAppCloudApiProvider } from "../services/otpProvider";
import { emergencyRecoverPhoneOnlyAccount } from "../services/emergencyPhoneRecoveryService";
import { validateProductionEnv } from "../config/env";
import { verifyOtpRequiredIndexes } from "../config/otpIndexes";
import { isVerified } from "../middleware/auth";
import { connectSafeTestDb } from "./testHelpers";

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/auth", authRoutes);

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const statusCode =
    err && typeof err === "object" && "statusCode" in err && typeof err.statusCode === "number"
      ? err.statusCode
      : 500;
  const message = err instanceof Error ? err.message : "Internal server error";
  const code =
    err && typeof err === "object" && "code" in err && typeof err.code === "string"
      ? err.code
      : "INTERNAL_ERROR";
  res.status(statusCode).json({
    success: false,
    message,
    code,
  });
});

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

async function runPhoneOtpTests() {
  console.log("=== STARTING HARDENED WHATSAPP PHONE OTP TEST SUITE ===");
  await connectSafeTestDb();

  const origEnableWa = process.env.ENABLE_WHATSAPP_OTP;
  const origTurnstile = process.env.TURNSTILE_ENABLED;
  const origNodeEnv = process.env.NODE_ENV;
  const origDisableRl = process.env.DISABLE_RATE_LIMIT;
  process.env.NODE_ENV = "development";
  process.env.DISABLE_RATE_LIMIT = "true";
  process.env.TURNSTILE_ENABLED = "false";
  process.env.JWT_ACCESS_SECRET =
    process.env.JWT_ACCESS_SECRET || "test_jwt_access_secret_min_32_characters_long";
  process.env.JWT_REFRESH_SECRET =
    process.env.JWT_REFRESH_SECRET || "test_jwt_refresh_secret_min_32_characters_long";

  const sentOtps: Array<{ phone: string; otp: string }> = [];
  let shouldFailSend = false;

  otpService.setProvider({
    name: "mock-whatsapp",
    async sendOtp(phone: string, otp: string) {
      if (shouldFailSend) {
        throw new Error("Simulated WhatsApp Cloud API failure");
      }
      sentOtps.push({ phone, otp });
      return { sent: true, provider: "mock-whatsapp", messageId: `wamid.test.${Date.now()}` };
    },
  });

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.on("listening", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 5098;
  const baseUrl = `http://127.0.0.1:${port}`;

  const request = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {}
  ) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => null)) as any;
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    return { status: res.status, json, headers: res.headers, setCookies };
  };

  const extractCookieHeader = (setCookies: string[]) =>
    setCookies.map((c) => c.split(";")[0]).join("; ");

  const testPhones = [
    "9876500001", // 0: pending registration -> verified passwordless user
    "9876500002", // 1: admin user
    "9876500003", // 2: duplicate legacy phone
    "9876500004", // 3: provider failure & retry
    "9876500005", // 4: unverified existing user (takeover prevention)
    "9876500006", // 5: concurrent verification
    "9876500007", // 6: lockout user
    "9876500008", // 7: expired OTP user
    "9876500009", // 8: concurrent issuance
    "9876500010", // 9: authenticated phone enrollment
    "9876500011", // 10: rate limiting with protections enabled
  ];
  const testEmails = [
    "otp_unverified@example.com",
    "otp_google@example.com",
    "otp_admin@example.com",
    "otp_enroll@example.com",
  ];

  const cleanup = async () => {
    await User.deleteMany({
      $or: [
        {
          phone: {
            $in: [
              ...testPhones,
              ...testPhones.map((p) => `+91${p}`),
              ...testPhones.map((p) => `91${p}`),
            ],
          },
        },
        { email: { $in: testEmails } },
      ],
    });
    await PhoneOtpToken.deleteMany({ phone: { $in: testPhones } });
    await PendingPhoneRegistration.deleteMany({ phone: { $in: testPhones } });
    await PhoneOtpCooldown.deleteMany({
      key: { $in: testPhones.flatMap((p) => ["login", "register", "password_reset", "set_password", "phone_verify"].map((purpose) => `${p}:${purpose}`)) },
    });
  };

  await cleanup();

  // Ensure test DB email_1 index is sparse
  try {
    const indexes = await User.collection.indexes();
    const emailIdx = indexes.find((idx) => idx.name === "email_1");
    if (emailIdx && !emailIdx.sparse) {
      await User.collection.dropIndex("email_1");
      await User.syncIndexes();
    }
  } catch {
    // Ignore if collection doesn't exist yet
  }

  try {
    // [TEST 1] Feature flag disabled compatibility
    console.log("[TEST 1] Feature flag disabled compatibility");
    delete process.env.ENABLE_WHATSAPP_OTP;
    const featOff = await request("GET", "/api/auth/features");
    assert(featOff.status === 200 && featOff.json?.data?.whatsappOtpEnabled === false, "Feature flag must default to false");

    for (const ep of [
      "/api/auth/phone/send-otp",
      "/api/auth/phone/verify-otp",
      "/api/auth/login-otp",
      "/api/auth/phone/reset-password",
      "/api/auth/phone/enroll/send-otp",
      "/api/auth/phone/enroll/verify-otp",
      "/api/auth/set-password/send-otp",
      "/api/auth/set-password",
    ]) {
      const r = await request("POST", ep, { phone: testPhones[0] });
      assert(r.status === 503 && r.json?.code === "WHATSAPP_OTP_DISABLED", `${ep} must return 503 when disabled`);
    }

    // Phone+password login must NOT work when flag is disabled even for a verified phone
    const disabledPwdHash = await bcrypt.hash("MainBaseline#2026", 12);
    await User.create({
      name: "Unverified Phone User",
      email: testEmails[0],
      phone: testPhones[4],
      phoneVerified: true,
      passwordHash: disabledPwdHash,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    const phoneLoginDisabled = await request("POST", "/api/auth/login", {
      identifier: testPhones[4],
      password: "MainBaseline#2026",
    });
    assert(phoneLoginDisabled.status === 401, "Phone+password login must be disabled when ENABLE_WHATSAPP_OTP=false");

    // Email+password login works normally when flag is disabled
    const emailLoginDisabled = await request("POST", "/api/auth/login", {
      identifier: testEmails[0],
      password: "MainBaseline#2026",
    });
    assert(emailLoginDisabled.status === 200, "Email+password login must work when ENABLE_WHATSAPP_OTP=false");
    await User.deleteOne({ email: testEmails[0] });

    const disabledReg = await request("POST", "/api/auth/register", {
      name: "Disabled Phone User",
      phone: testPhones[0],
    });
    assert(disabledReg.status === 400 && disabledReg.json?.code === "WHATSAPP_OTP_DISABLED", "Passwordless registration must be blocked when OTP is disabled");

    // [TEST 2] Production env validation when ENABLE_WHATSAPP_OTP=true without credentials
    console.log("[TEST 2] Production env validation when WhatsApp OTP enabled");
    const envBackup: Record<string, string | undefined> = {
      NODE_ENV: process.env.NODE_ENV,
      WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
      WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
      ALLOW_PAYMENT_MOCK: process.env.ALLOW_PAYMENT_MOCK,
      ALLOW_AUTH_MOCK: process.env.ALLOW_AUTH_MOCK,
      ALLOW_EMAIL_MOCK: process.env.ALLOW_EMAIL_MOCK,
      ALLOW_LOGISTICS_MOCK: process.env.ALLOW_LOGISTICS_MOCK,
      DISABLE_RATE_LIMIT: process.env.DISABLE_RATE_LIMIT,
      RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
      TURNSTILE_ENABLED: process.env.TURNSTILE_ENABLED,
      TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
      TURNSTILE_FAIL_OPEN: process.env.TURNSTILE_FAIL_OPEN,
    };
    delete process.env.ALLOW_PAYMENT_MOCK;
    delete process.env.ALLOW_AUTH_MOCK;
    delete process.env.ALLOW_EMAIL_MOCK;
    delete process.env.ALLOW_LOGISTICS_MOCK;
    delete process.env.DISABLE_RATE_LIMIT;
    process.env.RAZORPAY_KEY_ID = "rzp_live_testonly_123";
    process.env.TURNSTILE_ENABLED = "true";
    process.env.TURNSTILE_SECRET_KEY = "test_turnstile_secret";
    delete process.env.TURNSTILE_FAIL_OPEN;
    process.env.ENABLE_WHATSAPP_OTP = "true";
    process.env.NODE_ENV = "production";
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    let envValidationError = "";
    try {
      validateProductionEnv();
    } catch (e: any) {
      envValidationError = e?.message || "";
    }
    assert(
      envValidationError.includes("WHATSAPP_ACCESS_TOKEN") && envValidationError.includes("WHATSAPP_PHONE_NUMBER_ID"),
      `validateProductionEnv must fail with missing WhatsApp credentials, got: ${envValidationError}`
    );
    for (const [k, v] of Object.entries(envBackup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }

    // Enable WhatsApp OTP for remaining tests
    process.env.ENABLE_WHATSAPP_OTP = "true";

    // [TEST 3] Existing unverified phone account takeover prevention
    console.log("[TEST 3] Unverified phone account takeover prevention");
    await User.create({
      name: "Historical Unverified User",
      email: testEmails[0],
      phone: testPhones[4],
      phoneVerified: false,
      passwordHash: disabledPwdHash,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    const sentBeforeUnverified = sentOtps.length;
    const unverifiedSend = await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[4],
      purpose: "login",
    });
    assert(unverifiedSend.status === 200 && sentOtps.length === sentBeforeUnverified, "Unverified phone must NOT receive login OTP");

    const unverifiedOtpLogin = await request("POST", "/api/auth/login-otp", {
      phone: testPhones[4],
      otp: "123456",
    });
    assert(unverifiedOtpLogin.status === 401, "login-otp must reject unverified phone accounts");

    const unverifiedReset = await request("POST", "/api/auth/phone/reset-password", {
      phone: testPhones[4],
      otp: "123456",
      newPassword: "AttackerPassword#2026",
    });
    assert(unverifiedReset.status === 400, "reset-password must reject unverified phone accounts");

    // [TEST 4] Pending registration & pre-hijacking prevention
    console.log("[TEST 4] Pending registration & pre-hijacking prevention");
    const regRes = await request("POST", "/api/auth/register", {
      name: "Virasat Phone User",
      phone: `+91 ${testPhones[0].slice(0, 5)} ${testPhones[0].slice(5)}`,
    });
    assert(
      regRes.status === 201 &&
        regRes.json?.data?.requiresPhoneVerification === true &&
        typeof regRes.json?.data?.challengeId === "string",
      "Phone-only registration should return challengeId"
    );
    const challengeId = regRes.json.data.challengeId;

    // User MUST NOT exist in User collection yet!
    const preUser = await User.findOne({ phone: testPhones[0] });
    assert(!preUser, "User must NOT be created before OTP ownership is proven");

    // Duplicate registration attempt against already-existing phone must NOT poison or send OTP
    const dupRegRes = await request("POST", "/api/auth/register", {
      name: "Attacker",
      phone: testPhones[4],
      password: "AttackerPassword#2026",
    });
    assert(dupRegRes.status === 201 && dupRegRes.json?.data?.challengeId, "Duplicate registration returns generic challengeId");
    const sentBeforeDupReg = sentOtps.length;
    await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[4],
      purpose: "register",
      challengeId: dupRegRes.json.data.challengeId,
    });
    assert(sentOtps.length === sentBeforeDupReg, "Duplicate registration challenge must NOT send OTP for existing phone");

    // Send OTP for legitimate pending registration
    const sendRegOtp = await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[0],
      purpose: "register",
      challengeId,
    });
    assert(sendRegOtp.status === 200 && sentOtps.length === 1, "Register OTP should be sent");
    const regOtp = sentOtps[sentOtps.length - 1].otp;

    // Cross-purpose & wrong-challengeId misuse must fail
    const wrongChallenge = await request("POST", "/api/auth/phone/verify-otp", {
      phone: testPhones[0],
      otp: regOtp,
      challengeId: "wrong-challenge-id",
    });
    assert(wrongChallenge.status === 400, "Wrong challengeId must fail");

    // Complete registration verification
    const verifyReg = await request("POST", "/api/auth/phone/verify-otp", {
      phone: testPhones[0],
      otp: regOtp,
      challengeId,
      purpose: "register",
    });
    assert(verifyReg.status === 200 && verifyReg.json?.data?.phoneVerified === true, "Pending registration should finalize");

    const createdUser = await User.findOne({ phone: testPhones[0] });
    assert(createdUser && createdUser.phoneVerified === true, "Finalized user must have phoneVerified=true");
    assert(isVerified({ emailVerified: false, phoneVerified: true, role: UserRole.CUSTOMER }) === true, "isVerified helper must allow verified customer phone checkout");
    assert(isVerified({ emailVerified: false, phoneVerified: true, role: UserRole.ADMIN }) === false, "isVerified helper must NEVER allow phone-only verification for ADMIN");
    assert(isVerified({ emailVerified: false, phoneVerified: false, role: UserRole.CUSTOMER }) === false, "isVerified helper must block unverified accounts");

    // Replay attack: same OTP/challenge cannot be reused
    const replayVerify = await request("POST", "/api/auth/phone/verify-otp", {
      phone: testPhones[0],
      otp: regOtp,
      challengeId,
    });
    assert(replayVerify.status === 400, "Reused registration OTP must be rejected");

    // [TEST 5] Concurrent OTP issuance & provider failure recovery
    console.log("[TEST 5] Concurrent OTP issuance & provider failure recovery");
    await User.create({
      name: "Concurrent Send User",
      phone: testPhones[8],
      phoneVerified: true,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    const sentBeforeConcurrent = sentOtps.length;
    const concurrentSends = await Promise.all(
      Array.from({ length: 5 }, () =>
        request("POST", "/api/auth/phone/send-otp", { phone: testPhones[8], purpose: "login" })
      )
    );
    const send200s = concurrentSends.filter((r) => r.status === 200);
    const send429s = concurrentSends.filter((r) => r.status === 429);
    assert(send200s.length === 1 && send429s.length === 4, `Expected 1x200 and 4x429 for concurrent sends, got ${send200s.length}x200, ${send429s.length}x429`);
    assert(sentOtps.length === sentBeforeConcurrent + 1, "Concurrent sends must trigger at most 1 WhatsApp charge");

    // Provider failure: must invalidate token and release cooldown for retry
    await User.create({
      name: "Provider Fail User",
      phone: testPhones[3],
      phoneVerified: true,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    shouldFailSend = true;
    const failSendRes = await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[3],
      purpose: "login",
    });
    shouldFailSend = false;
    assert(failSendRes.status === 500, "Provider delivery failure must propagate");
    const activeTokenAfterFail = await PhoneOtpToken.findOne({
      phone: testPhones[3],
      purpose: "login",
      usedAt: { $exists: false },
    });
    assert(!activeTokenAfterFail, "Failed provider delivery must not leave an active OTP token");
    const retryAfterFail = await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[3],
      purpose: "login",
    });
    assert(retryAfterFail.status === 200, "Retry after provider failure must NOT be blocked by 60s cooldown");

    // WhatsAppCloudApiProvider must reject 200 OK without accepted message id
    const origFetch = global.fetch;
    process.env.WHATSAPP_ACCESS_TOKEN = "test-wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "123456789";
    global.fetch = async () =>
      new Response(JSON.stringify({ messaging_product: "whatsapp", messages: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    let waMissingIdThrew = false;
    try {
      await new WhatsAppCloudApiProvider().sendOtp(testPhones[3], "123456");
    } catch {
      waMissingIdThrew = true;
    } finally {
      global.fetch = origFetch;
      delete process.env.WHATSAPP_ACCESS_TOKEN;
      delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    }
    assert(waMissingIdThrew, "WhatsAppCloudApiProvider must reject 200 response missing messages[0].id");

    // [TEST 6] OTP login, PASSWORD_NOT_SET, authenticated set-password, and OTP password reset
    console.log("[TEST 6] OTP login, set-password, and OTP password reset");
    const pwdNotSetRes = await request("POST", "/api/auth/login", {
      identifier: testPhones[0],
      password: "ValidPass123!",
    });
    assert(pwdNotSetRes.status === 401 && pwdNotSetRes.json?.code === "PASSWORD_NOT_SET", "Verified passwordless customer should get PASSWORD_NOT_SET");

    await request("POST", "/api/auth/phone/send-otp", { phone: testPhones[0], purpose: "login" });
    const loginOtp = sentOtps[sentOtps.length - 1].otp;
    const loginRes = await request("POST", "/api/auth/login-otp", {
      phone: testPhones[0],
      otp: loginOtp,
    });
    assert(loginRes.status === 200, "OTP login should succeed");
    const authCookies = extractCookieHeader(loginRes.setCookies);

    // Authenticated set-password
    const sendSetPwdOtp = await request(
      "POST",
      "/api/auth/set-password/send-otp",
      { phone: testPhones[0] },
      { Cookie: authCookies }
    );
    assert(sendSetPwdOtp.status === 200, "Authenticated set-password/send-otp should succeed");
    const setPwdOtp = sentOtps[sentOtps.length - 1].otp;
    const setPwdRes = await request(
      "POST",
      "/api/auth/set-password",
      { phone: testPhones[0], otp: setPwdOtp, newPassword: "VirasatSecure#2026" },
      { Cookie: authCookies }
    );
    assert(setPwdRes.status === 200 && setPwdRes.json?.data?.hasPassword === true, "Set password should succeed");

    // OTP password reset & session revocation
    const phonePwdLogin = await request("POST", "/api/auth/login", {
      identifier: testPhones[0],
      password: "VirasatSecure#2026",
    });
    assert(phonePwdLogin.status === 200, "Phone + password login should succeed");
    const loginCookies = extractCookieHeader(phonePwdLogin.setCookies);

    await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[0],
      purpose: "password_reset",
    });
    const resetOtp = sentOtps[sentOtps.length - 1].otp;
    const resetRes = await request("POST", "/api/auth/phone/reset-password", {
      phone: testPhones[0],
      otp: resetOtp,
      newPassword: "VirasatReset#2026",
    });
    assert(resetRes.status === 200, "Password reset via OTP should succeed");
    const refreshAfterReset = await request("POST", "/api/auth/refresh", undefined, { Cookie: loginCookies });
    assert(refreshAfterReset.status === 401, "Old refresh session must be revoked after OTP password reset");

    // [TEST 7] Authenticated phone enrollment (requireAuth)
    console.log("[TEST 7] Authenticated phone enrollment");
    const enrollPwdHash = await bcrypt.hash("EnrollPass#2026", 12);
    await User.create({
      name: "Enroll User",
      email: testEmails[3],
      emailVerified: true,
      passwordHash: enrollPwdHash,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    const unauthEnroll = await request("POST", "/api/auth/phone/enroll/send-otp", { phone: testPhones[9] });
    assert(unauthEnroll.status === 401, "Phone enrollment must require authentication");

    const enrollLogin = await request("POST", "/api/auth/login", {
      identifier: testEmails[3],
      password: "EnrollPass#2026",
    });
    const enrollCookies = extractCookieHeader(enrollLogin.setCookies);
    const enrollSend = await request(
      "POST",
      "/api/auth/phone/enroll/send-otp",
      { phone: testPhones[9] },
      { Cookie: enrollCookies }
    );
    assert(enrollSend.status === 200, "Authenticated phone enrollment send-otp should succeed");
    const enrollOtp = sentOtps[sentOtps.length - 1].otp;
    const enrollVerify = await request(
      "POST",
      "/api/auth/phone/enroll/verify-otp",
      { phone: testPhones[9], otp: enrollOtp },
      { Cookie: enrollCookies }
    );
    assert(enrollVerify.status === 200 && enrollVerify.json?.data?.phoneVerified === true, "Phone enrollment should verify and link phone");

    // Genuine recent auth (authTime): refreshing an old session MUST NOT bypass RECENT_AUTH_REQUIRED
    const enrollUserDoc = (await User.findOne({ email: testEmails[3] }))!;
    await Session.updateMany(
      { userId: enrollUserDoc._id },
      { $set: { authTime: Math.floor(Date.now() / 1000) - 20 * 60 } }
    );
    const refreshedOldSession = await request("POST", "/api/auth/refresh", undefined, { Cookie: enrollCookies });
    assert(refreshedOldSession.status === 200, `Refresh should succeed, got ${refreshedOldSession.status}`);
    const refreshedCookies = extractCookieHeader(refreshedOldSession.setCookies);
    const bypassAttempt = await request(
      "POST",
      "/api/auth/phone/enroll/send-otp",
      { phone: "9876500099" },
      { Cookie: refreshedCookies }
    );
    assert(
      bypassAttempt.status === 401 && bypassAttempt.json?.code === "RECENT_AUTH_REQUIRED",
      `Refreshing an old session must NOT bypass recent auth, got ${bypassAttempt.status} ${bypassAttempt.json?.code}`
    );

    // Account state snapshot / concurrent mutation protection
    await User.updateOne({ email: testEmails[3] }, { $inc: { tokenVersion: 0 } });
    await request("POST", "/api/auth/phone/send-otp", { phone: testPhones[9], purpose: "password_reset" });
    const stateChangeOtp = sentOtps[sentOtps.length - 1].otp;
    // Simulate concurrent tokenVersion bump before OTP consumption
    await User.updateOne({ email: testEmails[3] }, { $inc: { tokenVersion: 1 } });
    const staleStateReset = await request("POST", "/api/auth/phone/reset-password", {
      phone: testPhones[9],
      otp: stateChangeOtp,
      newPassword: "ConcurrentChange#2026",
    });
    assert(staleStateReset.status === 400, "OTP must be rejected if account state changed after issuance");

    // Verify OTP required indexes preflight passes when all indexes exist
    await Promise.all([
      User.syncIndexes(),
      PhoneOtpToken.syncIndexes(),
      PendingPhoneRegistration.syncIndexes(),
      PhoneOtpCooldown.syncIndexes(),
    ]);
    await verifyOtpRequiredIndexes();

    // Disabling ENABLE_WHATSAPP_OTP=false must not lock out already-verified phone-only customer verification status
    process.env.ENABLE_WHATSAPP_OTP = "false";
    assert(isVerified({ emailVerified: false, phoneVerified: true, role: UserRole.CUSTOMER }) === true, "Disabling OTP flag must preserve verified status for existing phone-only customers");

    // [TEST 9] Emergency phone-only account recovery when OTP is disabled
    console.log("[TEST 9] Emergency phone-only account recovery (OTP disabled)");
    const phoneOnlyRecoveryUser = await User.create({
      name: "Emergency Recovery Customer",
      phone: "9876500012",
      phoneVerified: true,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      tokenVersion: 0,
    });
    const emergencySession = await Session.create({
      userId: phoneOnlyRecoveryUser._id,
      refreshTokenHash: "dummy_hash",
      tokenHash: `emergency_tok_${Date.now()}`,
      expiresAt: new Date(Date.now() + 3600_000),
    });

    // Reject privileged account recovery
    const adminRecUser = await User.create({
      name: "Admin Emergency Block",
      email: "otp_admin_rec@example.com",
      phone: "9876500013",
      phoneVerified: true,
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
    });
    let adminRecRejected = false;
    try {
      await emergencyRecoverPhoneOnlyAccount({
        verifiedPhone: "9876500013",
        ownershipEvidence: "Support ticket #99123 verified",
        reason: "Attempted admin recovery",
        newPassword: "NewAdminPass#2026",
        actorId: adminRecUser._id.toString(),
        actorRole: UserRole.SUPER_ADMIN,
      });
    } catch (e: any) {
      adminRecRejected = e?.code === "PRIVILEGED_RECOVERY_FORBIDDEN";
    }
    assert(adminRecRejected, "Emergency recovery must forbid privileged accounts");

    // Reject bad order ownership verification
    let badOrderRejected = false;
    try {
      await emergencyRecoverPhoneOnlyAccount({
        userId: phoneOnlyRecoveryUser._id.toString(),
        verifiedOrderNumber: "SF-FAKE-999999",
        reason: "Customer lost WhatsApp access",
        newPassword: "RecoveredPass#2026",
        actorId: adminRecUser._id.toString(),
        actorRole: UserRole.SUPER_ADMIN,
      });
    } catch (e: any) {
      badOrderRejected = e?.code === "OWNERSHIP_VERIFICATION_FAILED";
    }
    assert(badOrderRejected, "Emergency recovery must reject non-matching order number");

    // Valid emergency recovery while ENABLE_WHATSAPP_OTP=false
    process.env.ALLOW_EMAIL_MOCK = "true";
    const recResult = await emergencyRecoverPhoneOnlyAccount({
      verifiedPhone: "9876500012",
      ownershipEvidence: "Verified KYC & support ticket #SUP-2026-884",
      reason: "WhatsApp OTP disabled; customer locked out",
      newEmail: "recovered_phone_cust@example.com",
      newPassword: "RecoveredPass#2026",
      actorId: adminRecUser._id.toString(),
      actorRole: UserRole.SUPER_ADMIN,
    });
    assert(recResult.passwordUpdated && recResult.emailVerificationSent && recResult.sessionsRevoked >= 1, "Emergency recovery must set credentials and revoke sessions");
    const revokedSess = await Session.findById(emergencySession._id);
    assert(Boolean(revokedSess?.revokedAt), "Existing session must be revoked after emergency recovery");
    const auditEntry = await AuditLog.findOne({ entityId: phoneOnlyRecoveryUser._id, action: "EMERGENCY_PHONE_ACCOUNT_RECOVERY" });
    assert(Boolean(auditEntry), "AuditLog entry must be created for emergency recovery");

    // Customer can now log in via email + recovered password even while ENABLE_WHATSAPP_OTP=false
    const recoveredLogin = await request("POST", "/api/auth/login", {
      identifier: "recovered_phone_cust@example.com",
      password: "RecoveredPass#2026",
    });
    assert(recoveredLogin.status === 200, "Customer must be able to log in with recovered credentials while OTP is disabled");

    await User.deleteMany({ _id: { $in: [phoneOnlyRecoveryUser._id, adminRecUser._id] } });
    await Session.deleteMany({ userId: phoneOnlyRecoveryUser._id });
    await AuditLog.deleteMany({ entityId: phoneOnlyRecoveryUser._id });
    process.env.ENABLE_WHATSAPP_OTP = "true";

    // [TEST 8] Concurrent verification, lockout, expiry, admin protection, duplicate phone, and active rate limiting
    console.log("[TEST 8] Concurrent verification, lockout, expiry, admin protection, and active rate limiting");
    await User.create({
      name: "Concurrent OTP User",
      phone: testPhones[5],
      phoneVerified: true,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    await request("POST", "/api/auth/phone/send-otp", { phone: testPhones[5], purpose: "login" });
    const concurrentOtp = sentOtps[sentOtps.length - 1].otp;
    const concurrentLogins = await Promise.all(
      Array.from({ length: 5 }, () =>
        request("POST", "/api/auth/login-otp", { phone: testPhones[5], otp: concurrentOtp })
      )
    );
    assert(concurrentLogins.filter((r) => r.status === 200).length === 1, "Only 1 concurrent OTP login may succeed");

    // Lockout after 5 failed attempts
    await User.create({
      name: "Lockout User",
      phone: testPhones[6],
      phoneVerified: true,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    await request("POST", "/api/auth/phone/send-otp", { phone: testPhones[6], purpose: "login" });
    for (let i = 0; i < 4; i++) {
      const bad = await request("POST", "/api/auth/login-otp", { phone: testPhones[6], otp: "000000" });
      assert(bad.status === 400, "Wrong OTP should return 400");
    }
    const fifthBad = await request("POST", "/api/auth/login-otp", { phone: testPhones[6], otp: "000000" });
    assert(fifthBad.status === 400 && fifthBad.json?.code === "VERIFICATION_LOCKED", "5th wrong OTP must lock token");

    // Expired OTP
    await User.create({
      name: "Expired User",
      phone: testPhones[7],
      phoneVerified: true,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    await request("POST", "/api/auth/phone/send-otp", { phone: testPhones[7], purpose: "login" });
    await PhoneOtpToken.updateMany({ phone: testPhones[7] }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const expiredRes = await request("POST", "/api/auth/login-otp", {
      phone: testPhones[7],
      otp: sentOtps[sentOtps.length - 1].otp,
    });
    assert(expiredRes.status === 400 && expiredRes.json?.code === "INVALID_OTP", "Expired OTP must be rejected");

    // Admin protection
    await User.create({
      name: "Admin User",
      email: testEmails[2],
      phone: testPhones[1],
      phoneVerified: true,
      passwordHash: disabledPwdHash,
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
    });
    const sentBeforeAdmin = sentOtps.length;
    const adminOtpReq = await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[1],
      purpose: "login",
    });
    assert(adminOtpReq.status === 200 && sentOtps.length === sentBeforeAdmin, "Admin phone must never receive customer OTP");

    // Duplicate legacy phone numbers
    await User.create([
      { name: "Dup 1", phone: testPhones[2], phoneVerified: true, role: UserRole.CUSTOMER, status: UserStatus.ACTIVE },
      { name: "Dup 2", phone: `+91${testPhones[2]}`, phoneVerified: true, role: UserRole.CUSTOMER, status: UserStatus.ACTIVE },
    ]);
    const dupLoginRes = await request("POST", "/api/auth/login-otp", { phone: testPhones[2], otp: "123456" });
    assert(dupLoginRes.status === 409 && dupLoginRes.json?.code === "DUPLICATE_PHONE_ACCOUNT", "Duplicate phone accounts must be rejected");

    // Active rate limiting (with DISABLE_RATE_LIMIT disabled)
    delete process.env.DISABLE_RATE_LIMIT;
    for (let i = 0; i < 5; i++) {
      await request("POST", "/api/auth/phone/send-otp", { phone: testPhones[10], purpose: "login" });
    }
    const rlHit = await request("POST", "/api/auth/phone/send-otp", { phone: testPhones[10], purpose: "login" });
    assert(rlHit.status === 429 && rlHit.json?.code === "RATE_LIMIT_EXCEEDED", `Expected 429 RATE_LIMIT_EXCEEDED with protections enabled, got ${rlHit.status}`);

    console.log("✅ ALL HARDENED WHATSAPP PHONE OTP TESTS PASSED!");
  } finally {
    otpService.resetProvider();
    if (origEnableWa === undefined) delete process.env.ENABLE_WHATSAPP_OTP;
    else process.env.ENABLE_WHATSAPP_OTP = origEnableWa;
    if (origTurnstile === undefined) delete process.env.TURNSTILE_ENABLED;
    else process.env.TURNSTILE_ENABLED = origTurnstile;
    if (origNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = origNodeEnv;
    if (origDisableRl === undefined) delete process.env.DISABLE_RATE_LIMIT;
    else process.env.DISABLE_RATE_LIMIT = origDisableRl;
    await cleanup();
    server.close();
    await mongoose.disconnect();
  }
}

runPhoneOtpTests().catch((err) => {
  console.error("❌ TEST RUNNER FAILED:", err);
  process.exit(1);
});
