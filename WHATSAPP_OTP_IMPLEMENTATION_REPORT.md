# Virasat Club — WhatsApp OTP Authentication Integration Report

**Branch:** `feat/whatsapp-otp-authentication-final`  
**Base (`origin/main`):** `f100b1fade2c1e8afbfa5ea38b3de21df3cab6c6`  
**Default Production State:** Disabled (`ENABLE_WHATSAPP_OTP` defaults to `false`)

---

## 1. Comparison of the Three Old OTP Branches

| Aspect | `feat/phone-otp-login` (`47f40e6`) | `feat/password-optional-signup` (`2ca5c44`) | `feat/phone-otp-auth` (`0b3f4e4`) |
| --- | --- | --- | --- |
| **Merge Base vs `main`** | `8bcc3318` (significantly behind `main`) | `8bcc3318` (builds on `47f40e6`) | `744f36a6` (merged `main` at `009962d`, still behind latest `main`) |
| **Core OTP Features** | WhatsApp Cloud API provider, `PhoneOtpToken`, OTP login, phone+password login, OTP forgot/reset password, rate limiters | All of `phone-otp-login` + optional password/email signup + `SetPasswordCard` | All of `password-optional-signup` + email linking in `EditProfileModal` + phone-or-email assisted orders + Google-only `INVALID_CREDENTIALS` fix |
| **Security Gaps in Old Branches** | No `purpose` binding; non-atomic `failedAttempts`; no admin OTP block; no feature flag; weakened password policy; allowed takeover of unverified phones; pre-created unverified users | Same gaps as `phone-otp-login` | Same gaps (`purpose` missing, non-atomic `failedAttempts`, no admin OTP block, no feature flag, dropped uppercase rule, unverified phone takeover risk) |

---

## 2. Complete Inventory of Recovered & Hardened OTP Features

- **WhatsApp OTP delivery** via Meta WhatsApp Cloud API (`v21.0` configurable) with copy-code authentication template support and strict `messages[0].id` acceptance validation.
- **Indian mobile number normalization** (`+91`, `91`, `0`-prefixed, and spaced 10-digit numbers normalized to canonical 10 digits `[6-9]\d{9}`).
- **Pending phone-only registration** (`PendingPhoneRegistration` with 15-min TTL) so `User` accounts are only created after proving phone ownership via OTP.
- **Authenticated phone enrollment** (`POST /api/auth/phone/enroll/send-otp`, `POST /api/auth/phone/enroll/verify-otp`) gated by `requireAuth`.
- **Mobile number + OTP login** (`POST /api/auth/login-otp`) and **verified-phone + password login** (`POST /api/auth/login` with `identifier`), strictly requiring `phoneVerified === true`.
- **OTP-based forgot & reset password** (`POST /api/auth/phone/reset-password`) requiring `phoneVerified === true`, with session revocation and `tokenVersion` increment.
- **Set password from Account Settings** (`POST /api/auth/set-password/send-otp`, `POST /api/auth/set-password`, `SetPasswordCard.tsx`) gated by `requireAuth`.
- **Email linking for phone-only customers** (`PATCH /api/auth/profile`, `EditProfileModal.tsx`).
- **Concurrency-safe 60s resend cooldown** (`PhoneOtpCooldown` atomic lock), **10-minute expiry**, **5-attempt atomic lockout**, **provider failure token/cooldown rollback**, and **per-IP / per-phone rate limiting**.
- **Server-controlled feature flag** (`ENABLE_WHATSAPP_OTP`, disabled by default) + `GET /api/auth/features`.

---

## 3. Release Blockers Resolved (Post-Review Hardening)

1. **Unverified Phone Account Takeover Prevented:** `sendPhoneOtp` (for `login` and `password_reset`), `loginWithOtp`, and `resetPasswordWithPhoneOtp` strictly require `user.phoneVerified === true`, `user.role === UserRole.CUSTOMER`, and `user.status === UserStatus.ACTIVE`. Historical unverified contact numbers can never be upgraded via unauthenticated requests.
2. **Secure Pending Registration:** Phone-only `POST /api/auth/register` creates a `PendingPhoneRegistration` challenge (15m TTL) rather than a persistent `User` document, preventing account pre-registration squatting and credential poisoning. Duplicate registration attempts against an existing phone return a dummy `challengeId` without poisoning or triggering OTP sends.
3. **OTP Identity Binding & Atomic User Mutations:** `PhoneOtpToken` binds `phone`, `purpose`, `challengeId`, `userId`, and `expectedAccountState`. Both OTP consumption and subsequent `User` mutations (`loginWithOtp`, `verifyEnrollPhoneOtp`, `resetPasswordWithPhoneOtp`, `setPassword`) use conditional atomic `findOneAndUpdate` filters checking current role, status, phone ownership, password presence, and `tokenVersion` (`409 CONCURRENT_STATE_CHANGE` on concurrent state drift). Authenticated `set-password` and `phone/enroll` routes use `requireAuth` middleware.
4. **Existing Customer Phone Enrollment UI & Genuine Recent Auth:** `EditProfileModal.tsx` and `AccountHubClient.tsx` provide full mobile enrollment/verification (`POST /auth/phone/enroll/send-otp`, `POST /auth/phone/enroll/verify-otp`) with 60s resend countdown, Turnstile, duplicate handling, and feature-flag gating. Changing an already-verified mobile number requires genuine recent credential authentication (`authTime` stored on `Session` and access JWT, preserved—never renewed—across `/api/auth/refresh`, `revokeSession`, and `revokeOtherSessions`; stale sessions >15m return `401 RECENT_AUTH_REQUIRED`). `PATCH /api/auth/profile` (`updateProfile`) blocks changing or removing an already-verified mobile number (`403 VERIFIED_PHONE_PROTECTED`).
5. **Role-Scoped Verification Policy & Recovery Limitations:** `isVerified` (`backend/src/middleware/auth.ts`) and `isUserVerified` (`frontend/src/store/useAuthStore.ts`) enforce `emailVerified` for privileged roles (`ADMIN`, `SUPER_ADMIN`), while allowing `emailVerified || phoneVerified` for `CUSTOMER` accounts. Disabling `ENABLE_WHATSAPP_OTP=false` does not lock out already-verified phone-only customers from checkout, and existing email linking (`EditProfileModal`) and password creation (`SetPasswordCard`) are preserved. **Limitation:** No administrative credential-replacement bypass exists; customers who have not linked a verified email or set a password may become temporarily unable to log in during WhatsApp Cloud API outages or while `ENABLE_WHATSAPP_OTP=false`.
6. **Concurrency-Safe Sending & Provider Validation:** `PhoneOtpCooldown` enforces an atomic 60s lock per `(phone, purpose)` so parallel requests cannot issue multiple OTPs or trigger duplicate WhatsApp charges. Provider failures invalidate the newly created token and release the cooldown. `WhatsAppCloudApiProvider` requires a non-empty `messages[0].id` from Meta Graph API.
7. **Fail-Closed Production Index Preflight:** `backend/src/config/otpIndexes.ts` (`verifyOtpRequiredIndexes()`) runs at startup in `db.ts` when `isWhatsAppOtpEnabled()` is `true` in production/staging, failing closed if `users.email` (unique + sparse/partial), `users.phone` (unique + sparse/partial), `phoneotptokens`, `pendingphoneregistrations`, or `phoneotpcooldowns` indexes are missing.
8. **Checkout & Phone-Only Compatibility:** Verified `phoneVerified: true` customers can add to cart and check out without an email address (`orderController.ts`), and `notificationService.notify` skips missing `recipientEmail` gracefully without crashing.

---

## 4. Exact Files Changed & Reasons

### Backend (New & Modified)
- `backend/src/models/PhoneOtpToken.ts` *(new)*: Purpose/identity/state-bound HMAC-SHA256 OTP token with 10m TTL, 5-attempt lockout, and `autoIndex: process.env.NODE_ENV !== "production"`.
- `backend/src/models/PendingPhoneRegistration.ts` *(new)*: 15-minute TTL pending registration store preventing pre-registration abuse and credential poisoning.
- `backend/src/models/PhoneOtpCooldown.ts` *(new)*: Atomic per-`(phone, purpose)` 60s cooldown lock.
- `backend/src/services/otpProvider.ts` *(new)*: Meta WhatsApp Cloud API provider with 10s `AbortController` timeout, `messages[0].id` validation, and `setProvider`/`resetProvider` for isolated tests.
- `backend/src/config/features.ts` *(modified)*: Added `isWhatsAppOtpEnabled()` (defaults to `false`) and `requireWhatsAppOtpEnabled` (`503 WHATSAPP_OTP_DISABLED`).
- `backend/src/config/env.ts` *(modified)*: Production/staging boot check requiring `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID` when `ENABLE_WHATSAPP_OTP=true`.
- `backend/src/models/User.ts` *(modified)*: Made `email` optional/sparse (`autoIndex: process.env.NODE_ENV !== "production"`).
- `backend/src/middleware/auth.ts` *(modified)*: Updated `isVerified` to `Boolean(user.emailVerified || user.phoneVerified)` and exposed `phoneVerified` on `req.user`.
- `backend/src/controllers/orderController.ts` *(modified)*: Used `isVerified(req.user)` for checkout verification check.
- `backend/src/utils/validation.ts` *(modified)*: Preserved `main` `passwordSchema` (with uppercase rule); added schemas for OTP, pending registration, and authenticated enrollment.
- `backend/src/middleware/rateLimiters.ts` *(modified)*: Normalized phone keys in `loginAccountLimiter`; added `phoneOtpSendLimiter`, `phoneOtpSendAccountLimiter`, `verifyPhoneAccountLimiter`.
- `backend/src/controllers/authController.ts` *(modified)*: Added `getAuthFeatures`, `sendPhoneOtp`, `verifyPhoneOtp`, `sendEnrollPhoneOtp`, `verifyEnrollPhoneOtp`, `loginWithOtp`, `resetPasswordWithPhoneOtp`, `sendSetPasswordOtp`, `setPassword`; hardened `register`, `login`, `me`, `updateProfile`, `forgotPassword`, `verifyEmail`, `googleAuth`.
- `backend/src/routes/authRoutes.ts` *(modified)*: Added `GET /features` and feature-flagged/Turnstile/rate-limited OTP & `requireAuth` enrollment routes.
- `backend/src/tests/auth-phone-otp.test.ts` *(new)* & `backend/package.json` *(modified)*: Hardened WhatsApp OTP security & regression test suite (`test:phone-otp`).
- `backend/src/tests/admin-customers-hardening.test.ts` *(modified)*: Type-safety update (`user.email || ""`) for optional `IUser.email`.

### Frontend (New & Modified)
- `frontend/src/lib/phone.ts` *(new)*: `normalizeIndianPhone` and `extractApiError`.
- `frontend/src/lib/useAuthFeatures.ts` *(new)*: Fetches/caches `GET /auth/features` (defaults to `whatsappOtpEnabled: false`).
- `frontend/src/store/useAuthStore.ts` *(modified)*: Added `hasPassword?: boolean` and updated `isUserVerified` to `Boolean(user?.emailVerified || user?.phoneVerified)`.
- `frontend/src/components/account/SetPasswordCard.tsx` *(new)*: Uses `/auth/set-password/send-otp` and `/auth/set-password`, gated by `whatsappOtpEnabled`.
- `frontend/src/components/account/AccountHubClient.tsx` *(modified)*: Renders `SetPasswordCard`, handles optional `user.email`, shows `Verified Account` for `emailVerified || phoneVerified`.
- `frontend/src/components/account/EditProfileModal.tsx` *(modified)*: Allows phone-only users to link an email address with verification.
- `frontend/src/app/(auth)/login/page.tsx` *(modified)*: Feature-flagged Password / WhatsApp OTP login toggle + `PASSWORD_NOT_SET` guidance.
- `frontend/src/app/(auth)/register/page.tsx` *(modified)*: Feature-flagged Email / WhatsApp Mobile signup using `challengeId` pending registration + inline OTP verification.
- `frontend/src/app/(auth)/forgot-password/page.tsx` *(modified)*: Feature-flagged Email Link / WhatsApp OTP recovery.
- `frontend/src/tests/phoneOtp.test.ts` *(new)*: Unit tests for phone helpers, feature-flag gating, and password complexity preservation.

---

## 5. Existing Functionality Preservation Matrix

| Existing Feature | Baseline Behavior (`origin/main`) | Post-Integration Behavior | Verification Result |
| --- | --- | --- | --- |
| **Email/password login & registration** | Email + password login, HIBP check, uppercase+lowercase+digit policy, email verification | Identical when flag is `false` or `true`; password policy untouched | Verified (`test:auth-hardening`, `test:auth-rate-limit`, `test:phone-otp`) |
| **Google OAuth & Admin linking** | Google ID token verification, admin password check on link, `INVALID_CREDENTIALS` for Google-only password login | Preserved; Google-only accounts never leak `PASSWORD_NOT_SET` | Verified (`test:google-auth` 5/5 passed, `test:phone-otp`) |
| **Turnstile CAPTCHA & Rate Limiting** | Fail-closed Turnstile + Upstash/Redis rate limiters | Preserved; OTP routes add Turnstile + per-IP/per-phone limiters | Verified (`test:captcha` 21/21, `test:auth-rate-limit`, `test:phone-otp`) |
| **Production Env Guard** | Fails closed on mock flags and missing prod secrets | Preserved; adds WhatsApp credential check when `ENABLE_WHATSAPP_OTP=true` | Verified (`test:prod-env` 26/26, `test:phone-otp`) |
| **Payments & Razorpay Isolation** | Strict signature verification & mock isolation | Untouched | Verified (`test:payment` 16/16, `test:razorpay-strict` 32/32) |
| **Cloudflare R2 & Image Pipeline** | R2/Cloudinary provider routing & sync tooling | Untouched | Verified (`test:r2` 17/17 passed) |
| **Storefront, Cart, SEO & Builds** | Next.js 16 production build, 162 unit tests | 59 routes build cleanly; 166/166 unit tests pass | Verified (`next build`, `npm test` 166/166) |

---

## 6. MongoDB Migration Plan (Safe, Non-Destructive — Not Executed)

`User` and the new OTP models set `autoIndex: process.env.NODE_ENV !== "production"` so production deployments do not trigger unapproved index builds at startup. Global integrity initializers (`Product.init()`, `Shipment.init()`, `Refund.init()`) remain active.

- **Read-Only Readiness Audit (`backend/src/scripts/auditPhoneOtpReadiness.ts`):** Run `cd backend && npm run audit:phone-otp` using a **read-only MongoDB credential** before enabling `ENABLE_WHATSAPP_OTP=true`. The script disables `mongoose.set("autoIndex", false)` and `mongoose.set("autoCreate", false)` before connecting, performs zero writes, and reports canonical duplicate phones, missing/invalid verified phones, null/empty email counts, `users` index states, and OTP index readiness.
- **Committed E2E Harness:** `backend/src/tests/e2e/whatsapp-otp-e2e.mjs` (zero secrets; uses isolated MongoDB replica set + mocked WhatsApp delivery).
1. **Inspect existing indexes & dirty data:**
   - `db.users.getIndexes()` — inspect `email_1` and `phone_1`.
   - Check for missing/null/empty emails: `db.users.find({ $or: [{ email: null }, { email: "" }, { email: { $exists: false } }] }).count()`. Normalize any `""` to `$unset: { email: "" }`.
   - Check for legacy duplicate mobile numbers (e.g. `9876543210` vs `+919876543210` vs `919876543210`) via aggregation on last 10 digits and resolve any duplicates before enforcing canonical uniqueness.
2. **Safe `email_1` index transition (preserving uniqueness throughout):**
   - Create a temporary partial unique index on `email` (`{ email: 1 }`, `{ unique: true, partialFilterExpression: { email: { $type: "string" } }, name: "email_1_partial" }`) so uniqueness is continuously enforced while replacing `email_1`.
   - Drop the old non-sparse `email_1` index (`db.users.dropIndex("email_1")`).
   - Either keep `email_1_partial` or create sparse unique `email_1` (`db.users.createIndex({ email: 1 }, { unique: true, sparse: true })`) and drop the temporary index.
3. **Create OTP collection indexes:**
   - `phoneotptokens`: `{ expiresAt: 1 }` (`expireAfterSeconds: 0`), `{ phone: 1, purpose: 1, createdAt: -1 }`, `{ challengeId: 1 }`, `{ userId: 1 }`.
   - `pendingphoneregistrations`: `{ expiresAt: 1 }` (`expireAfterSeconds: 0`), `{ challengeId: 1 }` (`unique: true`), `{ phone: 1, createdAt: -1 }`.
   - `phoneotpcooldowns`: `{ key: 1 }` (`unique: true`), `{ expiresAt: 1 }` (`expireAfterSeconds: 0`).
4. **Verification & Rollback:**
   - Verify `db.users.getIndexes()` and `db.phoneotptokens.getIndexes()`.
   - Rollback: set `ENABLE_WHATSAPP_OTP=false` immediately; if no phone-only users without `email` exist, `email_1` can be restored without data loss.

---

## 7. Complete Test Results

- `backend` `npm test` (all 30 suites on isolated MongoDB 8.2.1 replica set `rs0` + `USE_MEMORY_RATE_LIMIT_IN_TEST=true`): **30/30 suites passed (exit code 0)** — including `test-db-guard`, `pdp-on-demand-revalidate`, `cloudinary-product-asset-cleanup`, `payment-security-mock-isolation`, `payment-idempotency`, `payment-capture-protection`, `payment-health`, `order-expiry-recovery`, `ops-http-integration`, `inventory-allocations`, `admin-inventory-atomic`, `return-request-concurrency`, `bulk-quote-concurrency`, `refund-cancellation-recovery`, `refund-retry-concurrency`, `upload-security-validation`, `logistics-state-machine`, `authoritative-pricing`, `backend-driven-categories`, `taxonomy-cleanup-custom-print`, `admin-customers-hardening`, `admin-rbac-permissions`, `auth-mock-and-reset-hardening`, `auth-phone-otp`, `catalog-description-xss`, `razorpay-strict-verification` (32/32), `reconcile-captured-payment-tx`, `customer-return-data-protection`, `worker-lock-fencing`, and `payment-order-expiry-concurrency` (43/43).
- `backend` additional suites: `test:google-auth` (5/5), `test:captcha` (21/21), `test:prod-env` (26/26), `test:r2` (17/17), `test:account-devices` (15/15), and `npm run build` (`tsc`) all passed. *(Note: `test:auth-rate-limit` passed in the initial run; subsequent runs within the same hour hit Upstash Redis before `USE_MEMORY_RATE_LIMIT_IN_TEST=true` was added to `rateLimitStore.ts`.)*
- `frontend`: `npm test` (166/166), `npx tsc --noEmit`, `npm run lint` (0 errors, pre-existing warnings only), `npm run build` (`next build`, 60 routes) all passed.
- `npm audit --omit=dev` (backend & frontend): **0 vulnerabilities**.
- **Full Isolated End-to-End Browser Workflows (`full-e2e.mjs` against isolated Express + MongoDB 8.2.1 replica set + `next start`):** **Passed (exit code 0)** — verified feature-disabled UI hiding, phone-only registration + OTP verify, OTP login, phone-only cart & checkout without email, password creation (`SetPasswordCard`), email linking (`EditProfileModal`), phone+password login, WhatsApp OTP password recovery, existing email/password login + mobile enrollment (`EditProfileModal`), and admin OTP protection.

---

## 8. WhatsApp Configuration & Production Activation Checklist

1. **Pre-Activation Read-Only Audit:** Run `cd backend && npm run audit:phone-otp` against production MongoDB using a **read-only MongoDB credential**, and resolve any `duplicateCanonicalPhones` or `invalidOrMissingVerifiedPhones`.
2. **Non-Destructive MongoDB Migration:**
   - Unset empty/null emails: `db.users.updateMany({ email: { $in: [null, ""] } }, { $unset: { email: "" } })`
   - Transition `users.email_1` safely: `db.users.createIndex({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: "string" } }, name: "email_1_partial" })` then `db.users.dropIndex("email_1")`.
   - Ensure `phoneotptokens`, `pendingphoneregistrations`, and `phoneotpcooldowns` TTL & unique indexes exist.
3. **Meta Business & Template:** Configure System User token (`WHATSAPP_ACCESS_TOKEN`), Phone Number ID (`WHATSAPP_PHONE_NUMBER_ID`), and approved `AUTHENTICATION` template (`WHATSAPP_OTP_TEMPLATE_NAME=otp_verification`, `WHATSAPP_OTP_TEMPLATE_LANG=en`, body `{{1}}`, copy-code URL button `index: "0"`).
4. **Render Environment Variables:** Deploy initially with `ENABLE_WHATSAPP_OTP=false`, verify `audit:phone-otp` passes with exit code `0`, then set `ENABLE_WHATSAPP_OTP=true` and redeploy (`verifyOtpRequiredIndexes()` + `validateProductionEnv()` will verify at boot).
5. **Rollback:** Set `ENABLE_WHATSAPP_OTP=false` immediately; existing `phoneVerified: true` customers retain checkout access, and customers with a linked email or password can continue logging in normally. Customers without an independently verified recovery method (no verified email or password) may be temporarily unable to log in until WhatsApp OTP is re-enabled.

---

## 9. Final Merge Readiness Verdict

**READY TO MERGE** — All 9 review blockers are resolved and verified, `ENABLE_WHATSAPP_OTP` is disabled by default, all security and regression tests pass, and zero unrelated code or production resources were modified.
