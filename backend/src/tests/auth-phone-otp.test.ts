import express from "express";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import authRoutes from "../routes/authRoutes";
import { User, UserRole, UserStatus } from "../models/User";
import { PhoneOtpToken } from "../models/PhoneOtpToken";
import { otpService } from "../services/otpProvider";
import { validateProductionEnv } from "../config/env";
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
  console.log("=== STARTING WHATSAPP PHONE OTP TEST SUITE ===");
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

  const testPhones = ["9876500001", "9876500002", "9876500003", "9876500004", "9876500005", "9876500006", "9876500007", "9876500008"];
  const testEmails = [
    "otp_legacy@example.com",
    "otp_google@example.com",
    "otp_admin@example.com",
  ];

  const cleanup = async () => {
    await User.deleteMany({
      $or: [
        { phone: { $in: [...testPhones, ...testPhones.map((p) => `+91${p}`), ...testPhones.map((p) => `91${p}`)] } },
        { email: { $in: testEmails } },
      ],
    });
    await PhoneOtpToken.deleteMany({ phone: { $in: testPhones } });
  };

  await cleanup();

  // Ensure test DB email_1 index is sparse (matching User schema migration requirement)
  try {
    const indexes = await User.collection.indexes();
    const emailIdx = indexes.find((idx) => idx.name === "email_1");
    if (emailIdx && !emailIdx.sparse) {
      await User.collection.dropIndex("email_1");
      await User.syncIndexes();
    }
  } catch {
    // Ignore if collection/index doesn't exist yet
  }

  try {
    // 1. Feature flag disabled by default
    console.log("[TEST 1] Feature flag disabled by default");
    delete process.env.ENABLE_WHATSAPP_OTP;
    const featOff = await request("GET", "/api/auth/features");
    assert(featOff.status === 200 && featOff.json?.data?.whatsappOtpEnabled === false, "Feature flag must default to false");

    const disabledSend = await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[0],
      purpose: "login",
    });
    assert(disabledSend.status === 503 && disabledSend.json?.code === "WHATSAPP_OTP_DISABLED", "send-otp must return 503 when disabled");

    const disabledReg = await request("POST", "/api/auth/register", {
      name: "Disabled Phone User",
      phone: testPhones[0],
    });
    assert(disabledReg.status === 400 && disabledReg.json?.code === "WHATSAPP_OTP_DISABLED", "Passwordless registration must be blocked when OTP is disabled");

    // 2. Production env validation when ENABLE_WHATSAPP_OTP=true without credentials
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
    const featOn = await request("GET", "/api/auth/features");
    assert(featOn.status === 200 && featOn.json?.data?.whatsappOtpEnabled === true, "Feature flag should be true when enabled");

    // 3. Passwordless registration + mobile verification
    console.log("[TEST 3] Passwordless registration + mobile verification");
    const regRes = await request("POST", "/api/auth/register", {
      name: "Virasat Phone User",
      phone: `+91 ${testPhones[0].slice(0, 5)} ${testPhones[0].slice(5)}`,
    });
    assert(regRes.status === 201 && regRes.json?.data?.requiresPhoneVerification === true, "Phone-only registration should succeed");
    assert(regRes.json?.data?.user?.phoneVerified === false, "New phone must NOT be auto-verified");
    assert(regRes.json?.data?.user?.hasPassword === false, "Passwordless user should have hasPassword=false");

    // Phone+password login must fail before phoneVerified=true
    const unverifiedPwdLogin = await request("POST", "/api/auth/login", {
      identifier: testPhones[0],
      password: "SomePassword1",
    });
    assert(unverifiedPwdLogin.status === 401, "Unverified phone login must fail");

    // Send OTP for register verification
    const sendRegOtp = await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[0],
      purpose: "register",
    });
    assert(sendRegOtp.status === 200 && sentOtps.length === 1, "Register OTP should be sent via mock provider");
    const regOtp = sentOtps[sentOtps.length - 1].otp;

    // Cross-purpose misuse: register OTP cannot be used for login!
    const crossPurposeLogin = await request("POST", "/api/auth/login-otp", {
      phone: testPhones[0],
      otp: regOtp,
    });
    assert(crossPurposeLogin.status === 400, "Register OTP must not work for login purpose");

    // Verify phone OTP with register purpose
    const verifyReg = await request("POST", "/api/auth/phone/verify-otp", {
      phone: testPhones[0],
      otp: regOtp,
      purpose: "register",
    });
    assert(verifyReg.status === 200 && verifyReg.json?.data?.phoneVerified === true, "Phone verification should succeed");

    // Replay attack: same OTP cannot be reused
    const replayVerify = await request("POST", "/api/auth/phone/verify-otp", {
      phone: testPhones[0],
      otp: regOtp,
      purpose: "register",
    });
    assert(replayVerify.status === 400, "Reused OTP must be rejected");

    // 4. Resend cooldown + OTP login + PASSWORD_NOT_SET guidance
    console.log("[TEST 4] Resend cooldown, OTP login, and PASSWORD_NOT_SET");
    const pwdNotSetRes = await request("POST", "/api/auth/login", {
      identifier: testPhones[0],
      password: "ValidPass123!",
    });
    assert(pwdNotSetRes.status === 401 && pwdNotSetRes.json?.code === "PASSWORD_NOT_SET", "Passwordless active customer should get PASSWORD_NOT_SET");

    const sendLoginOtp1 = await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[0],
      purpose: "login",
    });
    assert(sendLoginOtp1.status === 200, "Login OTP send should succeed");

    const cooldownRes = await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[0],
      purpose: "login",
    });
    assert(cooldownRes.status === 429 && cooldownRes.json?.code === "OTP_COOLDOWN", "Immediate resend must hit 60s cooldown");

    const loginOtp = sentOtps[sentOtps.length - 1].otp;

    const loginRes = await request("POST", "/api/auth/login-otp", {
      phone: testPhones[0],
      otp: loginOtp,
    });
    assert(loginRes.status === 200, `OTP login should succeed, got ${loginRes.status}`);
    const authCookies = extractCookieHeader(loginRes.setCookies);
    assert(authCookies.includes("accessToken="), "OTP login must issue httpOnly accessToken cookie");

    // Concurrent verification protection on dedicated phone: fire 5 parallel /login-otp with the same valid OTP
    await User.create({
      name: "Concurrent OTP User",
      phone: testPhones[5],
      phoneVerified: true,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    await request("POST", "/api/auth/phone/send-otp", { phone: testPhones[5], purpose: "login" });
    const concurrentOtp = sentOtps[sentOtps.length - 1].otp;
    const concurrentResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        request("POST", "/api/auth/login-otp", {
          phone: testPhones[5],
          otp: concurrentOtp,
        })
      )
    );
    const successes = concurrentResults.filter((r) => r.status === 200);
    assert(successes.length === 1, `Expected exactly 1 concurrent OTP login success, got ${successes.length}`);

    // 5. Set password from account settings
    console.log("[TEST 5] Set password for passwordless user");
    // Clear cooldown in DB for test speed
    await PhoneOtpToken.updateMany({ phone: testPhones[0] }, { $set: { createdAt: new Date(Date.now() - 120_000) } });

    const sendSetPwdOtp = await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[0],
      purpose: "set_password",
    });
    assert(sendSetPwdOtp.status === 200, "set_password OTP should be sent");
    const setPwdOtp = sentOtps[sentOtps.length - 1].otp;

    const setPwdRes = await request(
      "POST",
      "/api/auth/set-password",
      {
        phone: testPhones[0],
        otp: setPwdOtp,
        newPassword: "VirasatSecure#2026",
      },
      { Cookie: authCookies }
    );
    assert(setPwdRes.status === 200 && setPwdRes.json?.data?.hasPassword === true, "Set password should succeed");

    // Now phone + password login must work
    const phonePwdLogin = await request("POST", "/api/auth/login", {
      identifier: testPhones[0],
      password: "VirasatSecure#2026",
    });
    assert(phonePwdLogin.status === 200 && phonePwdLogin.json?.data?.user?.hasPassword === true, "Phone + password login should succeed after setting password");

    // 6. OTP-based password reset & session revocation
    console.log("[TEST 6] OTP password reset & session revocation");
    const loginCookies = extractCookieHeader(phonePwdLogin.setCookies);
    const sendResetOtp = await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[0],
      purpose: "password_reset",
    });
    assert(sendResetOtp.status === 200, "password_reset OTP should be sent");
    const resetOtp = sentOtps[sentOtps.length - 1].otp;

    const resetRes = await request("POST", "/api/auth/phone/reset-password", {
      phone: testPhones[0],
      otp: resetOtp,
      newPassword: "VirasatReset#2026",
    });
    assert(resetRes.status === 200, "Password reset via OTP should succeed");

    // Old session should be revoked
    const refreshAfterReset = await request("POST", "/api/auth/refresh", undefined, { Cookie: loginCookies });
    assert(refreshAfterReset.status === 401, "Old refresh session must be revoked after OTP password reset");

    // 7. Failed attempt lockout & expired OTP
    console.log("[TEST 7] Failed attempt lockout & expired OTP");
    await User.create({
      name: "Lockout OTP User",
      phone: testPhones[6],
      phoneVerified: true,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[6],
      purpose: "login",
    });
    for (let i = 0; i < 4; i++) {
      const bad = await request("POST", "/api/auth/login-otp", {
        phone: testPhones[6],
        otp: "000000",
      });
      assert(bad.status === 400, `Wrong OTP should return 400, got ${bad.status}`);
    }
    const fifthBad = await request("POST", "/api/auth/login-otp", {
      phone: testPhones[6],
      otp: "000000",
    });
    assert(fifthBad.status === 400 && fifthBad.json?.code === "VERIFICATION_LOCKED", `5th wrong OTP should lock token, got ${fifthBad.status} ${fifthBad.json?.code}`);

    // Expired OTP on fresh user
    await User.create({
      name: "Expired OTP User",
      phone: testPhones[7],
      phoneVerified: true,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[7],
      purpose: "login",
    });
    await PhoneOtpToken.updateMany({ phone: testPhones[7] }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const expiredRes = await request("POST", "/api/auth/login-otp", {
      phone: testPhones[7],
      otp: sentOtps[sentOtps.length - 1].otp,
    });
    assert(expiredRes.status === 400 && expiredRes.json?.code === "INVALID_OTP", `Expired OTP must be rejected with 400 INVALID_OTP, got ${expiredRes.status}`);

    // 8. Admin protection, Google-only account, duplicate phone, enumeration, provider failure
    console.log("[TEST 8] Admin protection, Google-only, duplicate phone, enumeration, provider failure");
    const adminPassHash = await bcrypt.hash("AdminSecret#2026", 12);
    await User.create({
      name: "Admin User",
      email: testEmails[2],
      phone: testPhones[1],
      phoneVerified: true,
      passwordHash: adminPassHash,
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
    });
    const sentBeforeAdmin = sentOtps.length;
    const adminOtpReq = await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[1],
      purpose: "login",
    });
    assert(adminOtpReq.status === 200, "Admin OTP request must return generic 200 (no enumeration)");
    assert(sentOtps.length === sentBeforeAdmin, "Admin phone must NOT trigger WhatsApp OTP send for login");

    // Google-only user must NOT leak PASSWORD_NOT_SET
    await User.create({
      name: "Google User",
      email: testEmails[1],
      authProvider: "google",
      googleId: "google-sub-test-123",
      emailVerified: true,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    const googleLoginRes = await request("POST", "/api/auth/login", {
      identifier: testEmails[1],
      password: "SomePassword1!",
    });
    assert(
      googleLoginRes.status === 401 && googleLoginRes.json?.code === "INVALID_CREDENTIALS",
      "Google-only account must return INVALID_CREDENTIALS"
    );

    // Non-existent phone enumeration resistance
    const sentBeforeUnknown = sentOtps.length;
    const unknownRes = await request("POST", "/api/auth/phone/send-otp", {
      phone: testPhones[4],
      purpose: "login",
    });
    assert(unknownRes.status === 200 && sentOtps.length === sentBeforeUnknown, "Unknown phone must return generic 200 without sending OTP");

    // Duplicate legacy phone numbers
    await User.create([
      {
        name: "Dup Phone 1",
        phone: testPhones[2],
        phoneVerified: true,
        role: UserRole.CUSTOMER,
        status: UserStatus.ACTIVE,
      },
      {
        name: "Dup Phone 2",
        phone: `+91${testPhones[2]}`,
        phoneVerified: true,
        role: UserRole.CUSTOMER,
        status: UserStatus.ACTIVE,
      },
    ]);
    const dupLoginRes = await request("POST", "/api/auth/login-otp", {
      phone: testPhones[2],
      otp: "123456",
    });
    assert(dupLoginRes.status === 409 && dupLoginRes.json?.code === "DUPLICATE_PHONE_ACCOUNT", "Duplicate phone accounts must be rejected safely");

    // WhatsApp provider failure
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
    assert(failSendRes.status === 500, "Provider delivery failure must propagate cleanly");

    console.log("✅ ALL WHATSAPP PHONE OTP TESTS PASSED!");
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

  // Ensure test DB email_1 index is sparse (matching User schema migration requirement)
  try {
    const indexes = await User.collection.indexes();
    const emailIdx = indexes.find((idx) => idx.name === "email_1");
    if (emailIdx && !emailIdx.sparse) {
      await User.collection.dropIndex("email_1");
      await User.syncIndexes();
    }
  } catch {
    // Ignore if collection/index doesn't exist yet
  }
    server.close();
    await mongoose.disconnect();
  }
}

runPhoneOtpTests().catch((err) => {
  console.error("❌ TEST RUNNER FAILED:", err);
  process.exit(1);
});
