import dotenv from 'dotenv';
dotenv.config();

import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { connectSafeTestDb } from './testHelpers';
import { User, UserRole, UserStatus } from '../models/User';
import { Session } from '../models/Session';
import { PasswordResetToken } from '../models/PasswordResetToken';
import { getJwtAccessSecret } from '../config/env';
import {
  login,
  logout,
  refresh,
  resetPassword,
  revokeSession,
  sha256Hex,
} from '../controllers/authController';
import { requireAuth } from '../middleware/auth';

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(condition: boolean, desc: string, details?: string): void {
  if (condition) {
    console.log(`  ✅ PASS: ${desc}`);
    passed++;
  } else {
    const msg = details ? `${desc} — ${details}` : desc;
    failures.push(msg);
    console.error(`  ❌ FAIL: ${msg}`);
    failed++;
  }
}

function createMockRes() {
  const cookies: Record<string, any> = {};
  const cleared: string[] = [];
  const res: any = {
    statusCode: 200,
    data: null,
    cookies,
    cleared,
    cookie(name: string, value: string) {
      cookies[name] = value;
      return this;
    },
    clearCookie(name: string) {
      cleared.push(name);
      delete cookies[name];
      return this;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.data = payload;
      return this;
    },
  };
  return res;
}

function runMiddleware(fn: any, req: any, res: any): Promise<any> {
  return new Promise((resolve) => {
    fn(req, res, (err: any) => resolve(err || null));
  });
}

function runController(fn: any, req: any, res: any): Promise<any> {
  return new Promise((resolve) => {
    let settled = false;
    const origJson = res.json.bind(res);
    res.json = (payload: any) => {
      origJson(payload);
      if (!settled) {
        settled = true;
        resolve(null);
      }
      return res;
    };
    fn(req, res, (err: any) => {
      if (!settled) {
        settled = true;
        resolve(err || null);
      }
    });
  });
}

async function runTests() {
  console.log('╔════════════════════════════════════════════════════════════════╗');
  console.log('║  Auth, Logout, Refresh & Lockout State Machine Suite           ║');
  console.log('╚════════════════════════════════════════════════════════════════╝\n');

  const cleanupUserIds: mongoose.Types.ObjectId[] = [];

  try {
    await connectSafeTestDb();
    console.log(`Connected to isolated test DB: ${mongoose.connection.name}\n`);

    const password = 'ValidPassword!9988';
    const passwordHash = await bcrypt.hash(password, 10);

    // ───────────────────────────────────────────────────────────────────────────
    // B1 (A-H1): logout & revokeSession immediately invalidate access tokens
    // ───────────────────────────────────────────────────────────────────────────
    console.log('[B1 (A-H1): LOGOUT & REVOKE SESSION ACCESS TOKEN INVALIDATION]');

    const userB1 = await User.create({
      name: 'Auth B1',
      email: `auth_b1_${Date.now()}@example.com`,
      passwordHash,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      tokenVersion: 0,
    });
    cleanupUserIds.push(userB1._id as mongoose.Types.ObjectId);

    const resLogin1 = createMockRes();
    await runController(
      login,
      { body: { email: userB1.email, password }, headers: { 'user-agent': 'Mozilla/5.0' }, ip: '127.0.0.1' },
      resLogin1
    );
    const access1 = resLogin1.cookies.accessToken;
    const refresh1 = resLogin1.cookies.refreshToken;
    check(Boolean(access1 && refresh1), 'B1.0 Login sets accessToken and refreshToken cookies');

    const errBeforeLogout = await runMiddleware(
      requireAuth,
      { headers: { authorization: `Bearer ${access1}` }, method: 'GET', baseUrl: '/api/orders', path: '/' },
      createMockRes()
    );
    check(errBeforeLogout === null, 'B1.0b Access token valid before logout');

    await runController(
      logout,
      { cookies: { refreshToken: refresh1, accessToken: access1 }, headers: {} },
      createMockRes()
    );

    const errAfterLogout = await runMiddleware(
      requireAuth,
      { headers: { authorization: `Bearer ${access1}` }, method: 'GET', baseUrl: '/api/orders', path: '/' },
      createMockRes()
    );
    check(errAfterLogout?.statusCode === 401, 'B1.1 Access token returns 401 immediately after logout');

    // Device A & Device B login; Device A revokes Device B -> Device B 401s, Device A stays valid
    const resDevA = createMockRes();
    await runController(
      login,
      { body: { email: userB1.email, password }, headers: { 'user-agent': 'Mozilla/5.0' }, ip: '127.0.0.1' },
      resDevA
    );
    const resDevB = createMockRes();
    await runController(
      login,
      { body: { email: userB1.email, password }, headers: { 'user-agent': 'Mozilla/5.0' }, ip: '127.0.0.1' },
      resDevB
    );
    const sessionB = await Session.findOne({ tokenHash: sha256Hex(resDevB.cookies.refreshToken) });

    const resRevokeB = createMockRes();
    await runController(
      revokeSession,
      {
        params: { id: sessionB!._id.toString() },
        user: { id: userB1._id.toString() },
        cookies: { refreshToken: resDevA.cookies.refreshToken },
      },
      resRevokeB
    );

    const errDevB = await runMiddleware(
      requireAuth,
      { headers: { authorization: `Bearer ${resDevB.cookies.accessToken}` }, method: 'GET', baseUrl: '/api/orders', path: '/' },
      createMockRes()
    );
    const errDevANew = await runMiddleware(
      requireAuth,
      { headers: { authorization: `Bearer ${resRevokeB.cookies.accessToken}` }, method: 'GET', baseUrl: '/api/orders', path: '/' },
      createMockRes()
    );
    check(errDevB?.statusCode === 401, 'B1.2 revokeSession invalidates revoked device access token immediately (401)');
    check(errDevANew === null, 'B1.3 revokeSession keeps current device access token valid');

    // ───────────────────────────────────────────────────────────────────────────
    // B2 (A-M2): refresh() rejects stale tokenVersion and revokes session
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[B2 (A-M2): REFRESH TOKENVERSION CHECK]');

    const staleRefresh = 'stale_rt_' + crypto.randomBytes(16).toString('hex');
    const staleSess = await Session.create({
      userId: userB1._id,
      refreshTokenHash: await bcrypt.hash(staleRefresh, 10),
      tokenHash: sha256Hex(staleRefresh),
      familyId: 'fam_stale',
      tokenVersion: 0, // userB1.tokenVersion is already >= 2
      expiresAt: new Date(Date.now() + 86400000),
    });

    const errStaleRefresh = await runController(
      refresh,
      { cookies: { refreshToken: staleRefresh }, headers: { 'user-agent': 'Mozilla/5.0' }, ip: '127.0.0.1' },
      createMockRes()
    );
    const reloadedStaleSess = await Session.findById(staleSess._id);
    check(
      errStaleRefresh?.statusCode === 401 && Boolean(reloadedStaleSess?.revokedAt),
      'B2.1 refresh() with stale tokenVersion is rejected (401) and revokes session'
    );

    // ───────────────────────────────────────────────────────────────────────────
    // B3 (A-H2): Unverified write gate cannot be bypassed via query string
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[B3 (A-H2): UNVERIFIED WRITE GATE QUERY-STRING BYPASS BLOCKED]');

    const unverifiedUser = await User.create({
      name: 'Unverified User',
      email: `unver_${Date.now()}@example.com`,
      passwordHash,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: false,
      tokenVersion: 0,
    });
    cleanupUserIds.push(unverifiedUser._id as mongoose.Types.ObjectId);
    const unverifiedToken = jwt.sign(
      { sub: unverifiedUser._id.toString(), role: unverifiedUser.role, tokenVersion: 0 },
      getJwtAccessSecret(),
      { expiresIn: '1h' }
    );

    const errBypass = await runMiddleware(
      requireAuth,
      {
        headers: { authorization: `Bearer ${unverifiedToken}` },
        method: 'POST',
        baseUrl: '/api/orders',
        path: '/',
        originalUrl: '/api/orders?x=/cart',
      },
      createMockRes()
    );
    check(
      errBypass?.statusCode === 403 && errBypass?.code === 'EMAIL_NOT_VERIFIED',
      'B3.1 POST /api/orders?x=/cart blocked with 403 EMAIL_NOT_VERIFIED'
    );

    const errLegitCart = await runMiddleware(
      requireAuth,
      {
        headers: { authorization: `Bearer ${unverifiedToken}` },
        method: 'POST',
        baseUrl: '/api/cart',
        path: '/add',
        originalUrl: '/api/cart/add',
      },
      createMockRes()
    );
    check(errLegitCart === null, 'B3.2 Legitimate POST /api/cart/add still allowed for unverified user');

    // ───────────────────────────────────────────────────────────────────────────
    // B4 (A-M3): Atomic refresh rotation under parallel calls
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[B4 (A-M3): ATOMIC PARALLEL REFRESH ROTATION]');

    const resLoginB4 = createMockRes();
    await runController(
      login,
      { body: { email: userB1.email, password }, headers: { 'user-agent': 'Mozilla/5.0' }, ip: '127.0.0.1' },
      resLoginB4
    );
    const rtB4 = resLoginB4.cookies.refreshToken;
    const reqB4 = { cookies: { refreshToken: rtB4 }, headers: { 'user-agent': 'Mozilla/5.0' }, ip: '127.0.0.1' };
    const [errR1, errR2] = await Promise.all([
      runController(refresh, reqB4, createMockRes()),
      runController(refresh, reqB4, createMockRes()),
    ]);
    const successCount = [errR1, errR2].filter((e) => e === null).length;
    const rejectCount = [errR1, errR2].filter((e) => e?.statusCode === 401).length;
    check(successCount === 1 && rejectCount === 1, 'B4.1 Parallel refresh with same token: exactly 1 succeeds and 1 rejects (401)');

    // ───────────────────────────────────────────────────────────────────────────
    // B5 (A-M4) & B6 (A-M5): Lockout decay after lockedUntil & resetPassword clears lockout
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[B5 (A-M4) & B6 (A-M5): LOCKOUT DECAY & RESET PASSWORD CLEARS LOCKOUT]');

    const lockUser = await User.create({
      name: 'Lock User',
      email: `lock_${Date.now()}@example.com`,
      passwordHash,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      failedLoginAttempts: 5,
      lockedUntil: new Date(Date.now() - 60_000), // expired 1 minute ago
    });
    cleanupUserIds.push(lockUser._id as mongoose.Types.ObjectId);

    const errExpiredLockWrong = await runController(
      login,
      { body: { email: lockUser.email, password: 'WrongPassword!123' }, headers: {}, ip: '127.0.0.1' },
      createMockRes()
    );
    const lockUserAfterWrong = await User.findById(lockUser._id);
    check(
      errExpiredLockWrong?.statusCode === 401 &&
        lockUserAfterWrong?.failedLoginAttempts === 1 &&
        !lockUserAfterWrong?.lockedUntil,
      'B5.1 Expired lockout decays failedLoginAttempts (resets to 0 -> 1 on wrong password, not 423)'
    );

    // Now lock the user actively and reset password -> lockout must clear
    await User.updateOne(
      { _id: lockUser._id },
      { $set: { failedLoginAttempts: 5, lockedUntil: new Date(Date.now() + 30 * 60_000) } }
    );
    const rawResetToken = crypto.randomBytes(24).toString('hex');
    await PasswordResetToken.create({
      userId: lockUser._id,
      tokenHash: sha256Hex(rawResetToken),
      expiresAt: new Date(Date.now() + 3600_000),
    });

    const newPassword = 'BrandNewStrongPassword!7766';
    const resReset = createMockRes();
    const errReset = await runController(
      resetPassword,
      { body: { token: rawResetToken, newPassword } },
      resReset
    );
    const lockUserAfterReset = await User.findById(lockUser._id);
    const resLoginAfterReset = createMockRes();
    const errLoginAfterReset = await runController(
      login,
      { body: { email: lockUser.email, password: newPassword }, headers: {}, ip: '127.0.0.1' },
      resLoginAfterReset
    );
    check(
      errReset === null &&
        resReset.statusCode === 200 &&
        lockUserAfterReset?.failedLoginAttempts === 0 &&
        !lockUserAfterReset?.lockedUntil,
      'B6.1 resetPassword clears failedLoginAttempts and lockedUntil'
    );
    check(
      errLoginAfterReset === null && resLoginAfterReset.statusCode === 200,
      'B6.2 User can log in immediately after resetPassword without hitting 423'
    );
  } catch (err) {
    console.error('Unhandled test exception:', err);
    failed++;
    failures.push(String(err));
  } finally {
    if (cleanupUserIds.length > 0) {
      await Session.deleteMany({ userId: { $in: cleanupUserIds } });
      await PasswordResetToken.deleteMany({ userId: { $in: cleanupUserIds } });
      await User.deleteMany({ _id: { $in: cleanupUserIds } });
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }

  console.log('\n════════════════════════════════════════════════════════════════');
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failures.length > 0) {
    console.log('Failures:', failures);
  }
  console.log('════════════════════════════════════════════════════════════════\n');

  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
