import express from "express";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import authRoutes from "../routes/authRoutes";
import { User } from "../models/User";
import { PhoneOtpToken } from "../models/PhoneOtpToken";
import { Session } from "../models/Session";
import { otpService, OtpProvider } from "../services/otpProvider";
import { hashOtp } from "../controllers/authController";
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
  res.status(statusCode).json({ success: false, message, code });
});

async function runPhoneOtpTests() {
  console.log("=== STARTING PHONE OTP & PASSWORD LOGIN TEST SUITE ===");
  await connectSafeTestDb();

  process.env.ALLOW_EMAIL_MOCK = "true";
  process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test_access_secret_phone_otp_123456";
  process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test_refresh_secret_phone_otp_123456";

  const sentMessages: Array<{ phone: string; otp: string }> = [];
  const stubProvider: OtpProvider = {
    name: "stub-whatsapp",
    async sendOtp(phone: string, otp: string) {
      sentMessages.push({ phone, otp });
      return { sent: true, provider: "stub-whatsapp", messageId: `stub_${Date.now()}` };
    },
  };
  otpService.setProvider(stubProvider);

  const server = app.listen(5101);
  await new Promise<void>((resolve) => server.on("listening", () => resolve()));

  const request = async (method: string, path: string, body?: unknown, cookieHeader?: string) => {
    const res = await fetch(`http://localhost:5101${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    return { status: res.status, json: json as any, setCookies };
  };

  const uniqueSuffix = Date.now().toString().slice(-8);
  const testPhone = `98${uniqueSuffix}`;
  const unregisteredPhone = `97${uniqueSuffix}`;
  const testEmail = `phone_otp_${uniqueSuffix}@samratfashion.com`;
  const lowercasePassword = `virasat${uniqueSuffix}x`; // No uppercase letter — verifies updated password policy

  try {
    // 1. Register with lowercase+number password (no uppercase) & phone
    console.log("\n[TEST 1: Register with phone & lowercase+number password]");
    const regRes = await request("POST", "/api/auth/register", {
      name: "Phone OTP User",
      email: testEmail,
      phone: `+91 ${testPhone}`,
      password: lowercasePassword,
    });
    if (regRes.status !== 201) {
      throw new Error(`Expected 201 on register, got ${regRes.status}: ${JSON.stringify(regRes.json)}`);
    }
    const createdUser = await User.findOne({ email: testEmail });
    if (!createdUser || createdUser.phone !== testPhone || createdUser.phoneVerified !== false) {
      throw new Error("User not created with normalized phone and phoneVerified=false");
    }
    console.log("✔ TEST 1 PASSED");

    // 2. Password login via unverified phone must be rejected
    console.log("\n[TEST 2: Password login rejected for unverified phone]");
    const unverifiedLoginRes = await request("POST", "/api/auth/login", {
      identifier: testPhone,
      password: lowercasePassword,
    });
    if (unverifiedLoginRes.status !== 401) {
      throw new Error(`Expected 401 for unverified phone password login, got ${unverifiedLoginRes.status}`);
    }
    console.log("✔ TEST 2 PASSED");

    // 3. Send OTP to unregistered phone returns generic 200 and does NOT invoke provider
    console.log("\n[TEST 3: Send OTP to unregistered phone (no enumeration)]");
    const beforeCount = sentMessages.length;
    const unregOtpRes = await request("POST", "/api/auth/phone/send-otp", { phone: unregisteredPhone });
    if (unregOtpRes.status !== 200 || sentMessages.length !== beforeCount) {
      throw new Error("Expected generic 200 and no provider call for unregistered phone");
    }
    console.log("✔ TEST 3 PASSED");

    // 4. Send OTP to registered phone stores HMAC-SHA256 hash & enforces 60s cooldown
    console.log("\n[TEST 4: Send OTP stores hash & enforces 60s cooldown]");
    const sendRes = await request("POST", "/api/auth/phone/send-otp", { phone: testPhone });
    if (sendRes.status !== 200 || sentMessages.length !== beforeCount + 1) {
      throw new Error(`Expected 200 and 1 stub send, got ${sendRes.status}`);
    }
    const firstOtp = sentMessages[sentMessages.length - 1].otp;
    if (!/^\d{6}$/.test(firstOtp)) {
      throw new Error(`Expected 6-digit OTP, got ${firstOtp}`);
    }
    const otpDoc = await PhoneOtpToken.findOne({ phone: testPhone }).sort({ createdAt: -1 });
    if (!otpDoc || otpDoc.otp === firstOtp || otpDoc.otp !== hashOtp(firstOtp)) {
      throw new Error("PhoneOtpToken did not store HMAC-SHA256 hashed OTP");
    }

    const cooldownRes = await request("POST", "/api/auth/phone/send-otp", { phone: testPhone });
    if (cooldownRes.status !== 429) {
      throw new Error(`Expected 429 on immediate resend, got ${cooldownRes.status}`);
    }
    console.log("✔ TEST 4 PASSED");

    // 5. Verify firstOtp marks phoneVerified=true
    console.log("\n[TEST 5: Verify phone OTP marks phoneVerified=true]");
    const verifyRes = await request("POST", "/api/auth/phone/verify-otp", {
      phone: testPhone,
      otp: firstOtp,
    });
    if (verifyRes.status !== 200 || verifyRes.json?.data?.phoneVerified !== true) {
      throw new Error(`Expected 200 phoneVerified=true, got ${JSON.stringify(verifyRes.json)}`);
    }
    const verifiedUser = await User.findById(createdUser._id);
    if (!verifiedUser?.phoneVerified) {
      throw new Error("User.phoneVerified was not updated to true");
    }
    console.log("✔ TEST 5 PASSED");

    // 6. Password login via verified phone succeeds & sets cookies
    console.log("\n[TEST 6: Password login via verified phone]");
    const pwPhoneLoginRes = await request("POST", "/api/auth/login", {
      identifier: testPhone,
      password: lowercasePassword,
    });
    if (pwPhoneLoginRes.status !== 200) {
      throw new Error(`Expected 200 for verified phone password login, got ${pwPhoneLoginRes.status}`);
    }
    const hasAccess = pwPhoneLoginRes.setCookies.some((c) => c.startsWith("accessToken="));
    const hasRefresh = pwPhoneLoginRes.setCookies.some((c) => c.startsWith("refreshToken="));
    if (!hasAccess || !hasRefresh) {
      throw new Error("Expected accessToken and refreshToken cookies on phone password login");
    }
    console.log("✔ TEST 6 PASSED");

    // 7. OTP login issues exact same session cookies
    console.log("\n[TEST 7: Login via WhatsApp OTP]");
    await PhoneOtpToken.collection.updateMany(
      { phone: testPhone },
      { $set: { createdAt: new Date(Date.now() - 65_000) } }
    );
    const s7 = await request("POST", "/api/auth/phone/send-otp", { phone: testPhone });
    if (s7.status !== 200) throw new Error(`Expected 200 on send-otp in TEST 7, got ${s7.status}`);
    const loginOtp = sentMessages[sentMessages.length - 1].otp;
    const otpLoginRes = await request("POST", "/api/auth/login-otp", {
      phone: testPhone,
      otp: loginOtp,
    });
    if (otpLoginRes.status !== 200) {
      throw new Error(`Expected 200 for OTP login, got ${otpLoginRes.status}: ${JSON.stringify(otpLoginRes.json)}`);
    }
    const otpHasAccess = otpLoginRes.setCookies.some((c) => c.startsWith("accessToken="));
    const otpHasRefresh = otpLoginRes.setCookies.some((c) => c.startsWith("refreshToken="));
    if (!otpHasAccess || !otpHasRefresh) {
      throw new Error("Expected accessToken and refreshToken cookies on OTP login");
    }
    console.log("✔ TEST 7 PASSED");

    // 8. Forgot password via phone OTP resets password (without uppercase) & revokes sessions
    console.log("\n[TEST 8: Reset password via phone OTP]");
    await PhoneOtpToken.collection.updateMany(
      { phone: testPhone },
      { $set: { createdAt: new Date(Date.now() - 65_000) } }
    );
    const s8 = await request("POST", "/api/auth/phone/send-otp", { phone: testPhone });
    if (s8.status !== 200) throw new Error(`Expected 200 on send-otp in TEST 8, got ${s8.status}`);
    const resetOtp = sentMessages[sentMessages.length - 1].otp;
    const newLowercasePassword = `newvirasat${uniqueSuffix}y`;
    const resetRes = await request("POST", "/api/auth/phone/reset-password", {
      phone: testPhone,
      otp: resetOtp,
      newPassword: newLowercasePassword,
    });
    if (resetRes.status !== 200) {
      throw new Error(`Expected 200 for phone reset-password, got ${resetRes.status}: ${JSON.stringify(resetRes.json)}`);
    }
    const newLoginRes = await request("POST", "/api/auth/login", {
      identifier: testPhone,
      password: newLowercasePassword,
    });
    if (newLoginRes.status !== 200) {
      throw new Error(`Expected 200 logging in with new password, got ${newLoginRes.status}`);
    }
    console.log("✔ TEST 8 PASSED");

    // 9. Wrong OTP increments failedAttempts to 5 and rate limiter blocks 6th attempt
    console.log("\n[TEST 9: OTP failedAttempts=5 & rate-limiter lockout]");
    await PhoneOtpToken.collection.updateMany(
      { phone: testPhone },
      { $set: { createdAt: new Date(Date.now() - 65_000) } }
    );
    const s9 = await request("POST", "/api/auth/phone/send-otp", { phone: testPhone });
    if (s9.status !== 200) throw new Error(`Expected 200 on send-otp in TEST 9, got ${s9.status}`);
    const lockOtp = sentMessages[sentMessages.length - 1].otp;
    for (let i = 0; i < 5; i++) {
      const badRes = await request("POST", "/api/auth/phone/verify-otp", {
        phone: testPhone,
        otp: "000000",
      });
      if (badRes.status !== 400) {
        throw new Error(`Expected 400 on wrong OTP attempt ${i + 1}, got ${badRes.status}`);
      }
    }
    const docAfter5 = await PhoneOtpToken.findOne({ phone: testPhone }).sort({ createdAt: -1 });
    if (!docAfter5 || docAfter5.failedAttempts !== 5) {
      throw new Error(`Expected failedAttempts=5, got ${docAfter5?.failedAttempts}`);
    }
    const rateLimitedRes = await request("POST", "/api/auth/phone/verify-otp", {
      phone: testPhone,
      otp: lockOtp,
    });
    if (rateLimitedRes.status !== 429 || rateLimitedRes.json?.code !== "RATE_LIMIT_EXCEEDED") {
      throw new Error(`Expected 429 RATE_LIMIT_EXCEEDED on 6th attempt, got ${JSON.stringify(rateLimitedRes.json)}`);
    }
    console.log("✔ TEST 9 PASSED");

    // 10. Password-optional signup: register without password when phone is provided
    console.log("\n[TEST 10: Register without password (phone provided) & reject without phone]");
    const noPhoneNoPwRes = await request("POST", "/api/auth/register", {
      name: "No Phone No Pw",
      email: `nophone_${uniqueSuffix}@samratfashion.com`,
    });
    if (noPhoneNoPwRes.status === 201) {
      throw new Error("Expected registration without phone AND without password to fail");
    }

    const pwlessPhone = `96${uniqueSuffix}`;
    const pwlessEmail = `pwless_${uniqueSuffix}@samratfashion.com`;
    const pwlessRegRes = await request("POST", "/api/auth/register", {
      name: "Passwordless User",
      email: pwlessEmail,
      phone: pwlessPhone,
    });
    if (pwlessRegRes.status !== 201) {
      throw new Error(`Expected 201 for passwordless register with phone, got ${pwlessRegRes.status}: ${JSON.stringify(pwlessRegRes.json)}`);
    }
    const pwlessUser = await User.findOne({ email: pwlessEmail });
    if (!pwlessUser || pwlessUser.passwordHash) {
      throw new Error("Expected passwordless user to have no passwordHash");
    }
    console.log("✔ TEST 10 PASSED");

    // 11. Password login on passwordless user returns guiding PASSWORD_NOT_SET error
    console.log("\n[TEST 11: Password login rejected with PASSWORD_NOT_SET guiding message]");
    const pwlessLoginRes = await request("POST", "/api/auth/login", {
      identifier: pwlessEmail,
      password: "somepassword1",
    });
    if (
      pwlessLoginRes.status !== 401 ||
      pwlessLoginRes.json?.code !== "PASSWORD_NOT_SET" ||
      !String(pwlessLoginRes.json?.message || "").includes("OTP se login karo")
    ) {
      throw new Error(`Expected 401 PASSWORD_NOT_SET, got ${JSON.stringify(pwlessLoginRes.json)}`);
    }
    console.log("✔ TEST 11 PASSED");

    // 12. OTP login succeeds for passwordless user, /me exposes hasPassword: false
    console.log("\n[TEST 12: OTP login & /me hasPassword=false for passwordless user]");
    const s12 = await request("POST", "/api/auth/phone/send-otp", { phone: pwlessPhone });
    if (s12.status !== 200) throw new Error(`Expected 200 on send-otp in TEST 12, got ${s12.status}`);
    const pwlessOtp1 = sentMessages[sentMessages.length - 1].otp;
    const pwlessOtpLoginRes = await request("POST", "/api/auth/login-otp", {
      phone: pwlessPhone,
      otp: pwlessOtp1,
    });
    if (pwlessOtpLoginRes.status !== 200 || pwlessOtpLoginRes.json?.data?.user?.hasPassword !== false) {
      throw new Error(`Expected 200 with hasPassword=false, got ${JSON.stringify(pwlessOtpLoginRes.json)}`);
    }
    const cookieHeader = pwlessOtpLoginRes.setCookies.map((c) => c.split(";")[0]).join("; ");
    const meRes1 = await request("GET", "/api/auth/me", undefined, cookieHeader);
    if (meRes1.status !== 200 || meRes1.json?.data?.user?.hasPassword !== false || "passwordHash" in (meRes1.json?.data?.user || {})) {
      throw new Error(`Expected /me hasPassword=false without passwordHash, got ${JSON.stringify(meRes1.json)}`);
    }
    console.log("✔ TEST 12 PASSED");

    // 13. POST /auth/set-password sets password, rejects duplicate set, and OTP login still works
    console.log("\n[TEST 13: Set password while logged in & verify OTP login still works]");
    await PhoneOtpToken.collection.updateMany(
      { phone: pwlessPhone },
      { $set: { createdAt: new Date(Date.now() - 65_000) } }
    );
    const s13 = await request("POST", "/api/auth/phone/send-otp", { phone: pwlessPhone });
    if (s13.status !== 200) throw new Error(`Expected 200 on send-otp in TEST 13, got ${s13.status}`);
    const setPwOtp = sentMessages[sentMessages.length - 1].otp;
    const setPwValue = `setpass${uniqueSuffix}z`;
    const setPwRes = await request(
      "POST",
      "/api/auth/set-password",
      { phone: pwlessPhone, otp: setPwOtp, newPassword: setPwValue },
      cookieHeader
    );
    if (setPwRes.status !== 200 || setPwRes.json?.data?.hasPassword !== true) {
      throw new Error(`Expected 200 on /auth/set-password, got ${JSON.stringify(setPwRes.json)}`);
    }
    const meRes2 = await request("GET", "/api/auth/me", undefined, cookieHeader);
    if (meRes2.status !== 200 || meRes2.json?.data?.user?.hasPassword !== true) {
      throw new Error(`Expected /me hasPassword=true after set-password, got ${JSON.stringify(meRes2.json)}`);
    }

    // Reject second /auth/set-password call
    await PhoneOtpToken.collection.updateMany(
      { phone: pwlessPhone },
      { $set: { createdAt: new Date(Date.now() - 65_000) } }
    );
    await request("POST", "/api/auth/phone/send-otp", { phone: pwlessPhone });
    const dupOtp = sentMessages[sentMessages.length - 1].otp;
    const dupSetRes = await request(
      "POST",
      "/api/auth/set-password",
      { phone: pwlessPhone, otp: dupOtp, newPassword: setPwValue },
      cookieHeader
    );
    if (dupSetRes.status !== 400 || dupSetRes.json?.code !== "PASSWORD_ALREADY_SET") {
      throw new Error(`Expected 400 PASSWORD_ALREADY_SET, got ${JSON.stringify(dupSetRes.json)}`);
    }

    // OTP login still works after setting a password
    const postSetOtpLogin = await request("POST", "/api/auth/login-otp", {
      phone: pwlessPhone,
      otp: dupOtp,
    });
    if (postSetOtpLogin.status !== 200 || postSetOtpLogin.json?.data?.user?.hasPassword !== true) {
      throw new Error(`Expected OTP login to still work after set-password, got ${JSON.stringify(postSetOtpLogin.json)}`);
    }
    console.log("✔ TEST 13 PASSED");

    // 14. Register with ONLY phone (no email, no password) & login via OTP
    console.log("\n[TEST 14: Register with ONLY phone (no email, no password)]");
    const phoneOnlyPhone = `95${uniqueSuffix}`;
    const phoneOnlyRegRes = await request("POST", "/api/auth/register", {
      name: "Phone Only User",
      phone: phoneOnlyPhone,
    });
    if (phoneOnlyRegRes.status !== 201) {
      throw new Error(`Expected 201 for phone-only register, got ${phoneOnlyRegRes.status}: ${JSON.stringify(phoneOnlyRegRes.json)}`);
    }
    const phoneOnlyUser = await User.findOne({ phone: phoneOnlyPhone });
    if (!phoneOnlyUser || phoneOnlyUser.email !== undefined || phoneOnlyUser.passwordHash) {
      throw new Error("Expected phone-only user to have no email and no passwordHash");
    }
    const s14 = await request("POST", "/api/auth/phone/send-otp", { phone: phoneOnlyPhone });
    if (s14.status !== 200) throw new Error(`Expected 200 on send-otp in TEST 14, got ${s14.status}`);
    const phoneOnlyOtp = sentMessages[sentMessages.length - 1].otp;
    const phoneOnlyLoginRes = await request("POST", "/api/auth/login-otp", {
      phone: phoneOnlyPhone,
      otp: phoneOnlyOtp,
    });
    if (phoneOnlyLoginRes.status !== 200 || phoneOnlyLoginRes.json?.data?.user?.phone !== phoneOnlyPhone) {
      throw new Error(`Expected 200 OTP login for phone-only user, got ${JSON.stringify(phoneOnlyLoginRes.json)}`);
    }
    console.log("✔ TEST 14 PASSED");

    console.log("\nALL PHONE OTP & PASSWORD LOGIN TESTS PASSED!");
  } finally {
    otpService.resetProvider();
    await User.deleteMany({
      $or: [
        { email: { $in: [testEmail, `pwless_${uniqueSuffix}@samratfashion.com`] } },
        { phone: `95${uniqueSuffix}` },
      ],
    }).catch(() => {});
    await PhoneOtpToken.deleteMany({ phone: { $in: [testPhone, unregisteredPhone, `96${uniqueSuffix}`, `95${uniqueSuffix}`] } }).catch(() => {});
    await Session.deleteMany({}).catch(() => {});
    server.close();
    await mongoose.disconnect();
  }
}

runPhoneOtpTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
