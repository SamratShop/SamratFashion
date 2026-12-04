import express from "express";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import assert from "assert";
import jwt from "jsonwebtoken";
import authRoutes from "../routes/authRoutes";
import { optionalAuth } from "../middleware/auth";
import { getJwtAccessSecret } from "../config/env";
import { User, UserRole, UserStatus } from "../models/User";
import { Session } from "../models/Session";
import { PasswordResetToken } from "../models/PasswordResetToken";
import { parseUserAgentDevice, maskIpAddress, sha256Hex } from "../controllers/authController";
import { connectSafeTestDb } from "./testHelpers";

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/auth", authRoutes);
app.get("/api/test/optional-auth", optionalAuth, (req, res) => {
  res.status(200).json({ user: (req as any).user || null });
});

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

function extractCookies(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {};
  const setCookieFn = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const rawList = typeof setCookieFn === "function" ? setCookieFn.call(headers) : [];
  for (const raw of rawList) {
    const firstPart = raw.split(";")[0];
    const eqIdx = firstPart.indexOf("=");
    if (eqIdx > 0) {
      result[firstPart.slice(0, eqIdx).trim()] = firstPart.slice(eqIdx + 1).trim();
    }
  }
  return result;
}

async function runAccountDevicesTests() {
  console.log("=== STARTING MULTI-DEVICE SESSIONS & ACCOUNT DEVICES TEST SUITE ===");
  let passed = 0;
  const pass = (label: string) => {
    passed++;
    console.log(`  PASS: ${label}`);
  };

  // Pure helper checks
  const winChrome = parseUserAgentDevice(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
  );
  assert.strictEqual(winChrome.device, "Chrome on Windows");
  assert.strictEqual(winChrome.isMobile, false);
  pass("1. parseUserAgentDevice parses Chrome on Windows");

  const androidChrome = parseUserAgentDevice(
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
  );
  assert.strictEqual(androidChrome.device, "Chrome on Android");
  assert.strictEqual(androidChrome.isMobile, true);
  pass("2. parseUserAgentDevice parses Chrome on Android as mobile");

  const unknownUa = parseUserAgentDevice(undefined);
  assert.strictEqual(unknownUa.device, "Unknown device");
  pass("3. parseUserAgentDevice falls back to Unknown device");

  assert.strictEqual(maskIpAddress("192.168.10.42"), "192.168.*.*");
  assert.strictEqual(maskIpAddress("::ffff:10.20.30.40"), "10.20.*.*");
  pass("4. maskIpAddress masks IPv4 and IPv4-mapped IPv6 addresses");

  await connectSafeTestDb();

  const origTurnstile = process.env.TURNSTILE_ENABLED;
  const origFrontend = process.env.FRONTEND_URL;
  process.env.TURNSTILE_ENABLED = "false";
  process.env.FRONTEND_URL = "http://localhost:3000";

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.on("listening", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 5101;
  const baseUrl = `http://localhost:${port}`;

  const req = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {}
  ) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3000",
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => null)) as any;
    return { status: res.status, json, cookies: extractCookies(res.headers) };
  };

  try {
    const password = "StrongPassword1!";
    const passwordHash = await bcrypt.hash(password, 10);

    const userA = await User.create({
      name: "Multi Device User",
      email: `multidevice-${Date.now()}@example.com`,
      passwordHash,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });

    const userB = await User.create({
      name: "Other User",
      email: `otheruser-${Date.now()}@example.com`,
      passwordHash,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });

    // (a) Login on device 1 (Windows Chrome) and device 2 (Android Chrome)
    const login1 = await req(
      "POST",
      "/api/auth/login",
      { email: userA.email, password },
      {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
      }
    );
    assert.strictEqual(login1.status, 200);
    assert.ok(login1.cookies.accessToken && login1.cookies.refreshToken);

    const login2 = await req(
      "POST",
      "/api/auth/login",
      { email: userA.email, password },
      {
        "User-Agent":
          "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36",
      }
    );
    assert.strictEqual(login2.status, 200);
    assert.ok(login2.cookies.accessToken && login2.cookies.refreshToken);

    const activeSessionsAfterLogin2 = await Session.find({
      userId: userA._id,
      revokedAt: { $exists: false },
    }).lean();
    assert.strictEqual(activeSessionsAfterLogin2.length, 2);
    pass("5. (a) Password login on second device does NOT revoke first device session");

    // Login userB so userB has an active session too
    const loginB = await req("POST", "/api/auth/login", { email: userB.email, password });
    assert.strictEqual(loginB.status, 200);
    const sessionB = await Session.findOne({ userId: userB._id, revokedAt: { $exists: false } }).lean();
    assert.ok(sessionB);

    // (b) GET /api/auth/sessions returns only caller's sessions with safe fields
    const cookieHeaderDevice2 = `accessToken=${login2.cookies.accessToken}; refreshToken=${login2.cookies.refreshToken}`;
    const listRes = await req("GET", "/api/auth/sessions", undefined, {
      Cookie: cookieHeaderDevice2,
    });
    assert.strictEqual(listRes.status, 200);
    const sessions = listRes.json?.data?.sessions;
    assert.strictEqual(Array.isArray(sessions), true);
    assert.strictEqual(sessions.length, 2);
    const currentRows = sessions.filter((s: any) => s.isCurrent === true);
    assert.strictEqual(currentRows.length, 1);
    assert.strictEqual(currentRows[0].device, "Chrome on Android");
    for (const s of sessions) {
      assert.strictEqual("tokenHash" in s, false);
      assert.strictEqual("refreshTokenHash" in s, false);
      assert.strictEqual("userAgent" in s, false);
      assert.ok(typeof s.ip === "string" && !s.ip.includes("127.0.0.1"));
    }
    pass("6. (b) GET /api/auth/sessions returns only caller's sessions with masked IP and no hashes/raw UA");

    // (c) DELETE of another user's session returns 404 and does not revoke it
    const crossDelete = await req(
      "DELETE",
      `/api/auth/sessions/${sessionB!._id.toString()}`,
      undefined,
      { Cookie: cookieHeaderDevice2 }
    );
    assert.strictEqual(crossDelete.status, 404);
    const sessionBAfter = await Session.findById(sessionB!._id).lean();
    assert.strictEqual(sessionBAfter?.revokedAt, undefined);
    pass("7. (c) DELETE of another user's session returns 404 and leaves it active");

    // (d0) revoke-others without refreshToken cookie fails closed (400) and preserves sessions
    const revokeOthersNoRefresh = await req("POST", "/api/auth/sessions/revoke-others", undefined, {
      Cookie: `accessToken=${login2.cookies.accessToken}`,
    });
    assert.strictEqual(revokeOthersNoRefresh.status, 400);
    const stillTwoSessions = await Session.find({
      userId: userA._id,
      revokedAt: { $exists: false },
    }).lean();
    assert.strictEqual(stillTwoSessions.length, 2);
    pass("8a. revoke-others without refreshToken cookie fails closed (400) without revoking sessions");

    // (d) POST /api/auth/sessions/revoke-others keeps current session, bumps tokenVersion, and revokes others
    const revokeOthersRes = await req("POST", "/api/auth/sessions/revoke-others", undefined, {
      Cookie: cookieHeaderDevice2,
    });
    assert.strictEqual(revokeOthersRes.status, 200);
    assert.strictEqual(revokeOthersRes.json?.data?.revokedCount, 1);
    assert.ok(revokeOthersRes.cookies.accessToken, "revoke-others re-issues accessToken cookie");
    assert.strictEqual(revokeOthersRes.cookies.refreshToken, undefined, "revoke-others must not rotate refreshToken");

    const remainingActive = await Session.find({
      userId: userA._id,
      revokedAt: { $exists: false },
    }).lean();
    assert.strictEqual(remainingActive.length, 1);
    assert.strictEqual(remainingActive[0].tokenHash, sha256Hex(login2.cookies.refreshToken));
    pass("8. (d) POST /api/auth/sessions/revoke-others keeps current session and revokes others");

    // 8b. (a) Device 1's old accessToken is immediately rejected (401) due to tokenVersion bump
    const device1MeAfterRevoke = await req("GET", "/api/auth/me", undefined, {
      Cookie: `accessToken=${login1.cookies.accessToken}`,
    });
    assert.strictEqual(device1MeAfterRevoke.status, 401);
    pass("8b. Device 1 old accessToken gets 401 on requireAuth after revoke-others");

    // 8c. (b) Device 1's refresh fails (401) because its session was revoked
    const device1RefreshAfterRevoke = await req("POST", "/api/auth/refresh", undefined, {
      Cookie: `refreshToken=${login1.cookies.refreshToken}`,
    });
    assert.strictEqual(device1RefreshAfterRevoke.status, 401);
    pass("8c. Device 1 refresh fails (401) after revoke-others");

    // 8d. (c) Current device's newly issued accessToken works (200) on requireAuth
    const newAccessTokenDevice2 = revokeOthersRes.cookies.accessToken;
    const device2MeAfterRevoke = await req("GET", "/api/auth/me", undefined, {
      Cookie: `accessToken=${newAccessTokenDevice2}`,
    });
    assert.strictEqual(device2MeAfterRevoke.status, 200);
    pass("8d. Current device new accessToken works (200) on requireAuth after revoke-others");

    // 8e. (d) Current device's refresh still works (200)
    const device2RefreshAfterRevoke = await req("POST", "/api/auth/refresh", undefined, {
      Cookie: `refreshToken=${login2.cookies.refreshToken}`,
      "User-Agent":
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36",
    });
    assert.strictEqual(device2RefreshAfterRevoke.status, 200);
    pass("8e. Current device refresh still works (200) after revoke-others");

    // 8f. Item 1: legacy JWT with NO tokenVersion claim is rejected on requireAuth (401) and treated as guest on optionalAuth when user.tokenVersion=1
    const legacyNoVersionToken = jwt.sign(
      { sub: userA._id.toString(), role: userA.role },
      getJwtAccessSecret(),
      { expiresIn: "1h" }
    );
    const legacyMeRes = await req("GET", "/api/auth/me", undefined, {
      Cookie: `accessToken=${legacyNoVersionToken}`,
    });
    assert.strictEqual(legacyMeRes.status, 401);
    const legacyOptionalRes = await req("GET", "/api/test/optional-auth", undefined, {
      Cookie: `accessToken=${legacyNoVersionToken}`,
    });
    assert.strictEqual(legacyOptionalRes.status, 200);
    assert.strictEqual(legacyOptionalRes.json?.user, null);

    const matchingMeRes = await req("GET", "/api/auth/me", undefined, {
      Cookie: `accessToken=${newAccessTokenDevice2}`,
    });
    assert.strictEqual(matchingMeRes.status, 200);
    const matchingOptionalRes = await req("GET", "/api/test/optional-auth", undefined, {
      Cookie: `accessToken=${newAccessTokenDevice2}`,
    });
    assert.strictEqual(matchingOptionalRes.status, 200);
    assert.strictEqual(matchingOptionalRes.json?.user?.id, userA._id.toString());
    pass("8f. Legacy JWT without tokenVersion fails requireAuth (401) and demotes optionalAuth to guest when user tokenVersion=1");

    // (e) Password reset STILL revokes all sessions
    const rawResetToken = crypto.randomBytes(24).toString("hex");
    await PasswordResetToken.create({
      userId: userA._id,
      tokenHash: sha256Hex(rawResetToken),
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });
    const resetRes = await req("POST", "/api/auth/reset-password", {
      token: rawResetToken,
      newPassword: "NewStrongPassword2!",
    });
    assert.strictEqual(resetRes.status, 200);
    const activeAfterReset = await Session.find({
      userId: userA._id,
      revokedAt: { $exists: false },
    }).lean();
    assert.strictEqual(activeAfterReset.length, 0);
    pass("9. (e) POST /api/auth/reset-password still revokes all sessions");

    console.log(`\nAccount Devices & Sessions Results: ${passed} passed, 0 failed`);
  } finally {
    process.env.TURNSTILE_ENABLED = origTurnstile;
    process.env.FRONTEND_URL = origFrontend;
    server.close();
    await mongoose.disconnect();
  }
}

runAccountDevicesTests().catch((err) => {
  console.error("Account devices test fatal error:", err);
  process.exit(1);
});
