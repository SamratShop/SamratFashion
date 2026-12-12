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
| **Security Gaps in Old Branches** | No `purpose` binding on `PhoneOtpToken`; non-atomic `failedAttempts` increment; no admin OTP block; no server feature flag; weakened password policy (dropped uppercase rule) | Same gaps as `phone-otp-login` | Same gaps (`purpose` missing, non-atomic `failedAttempts`, no admin OTP block, no feature flag, dropped uppercase rule) |

---

## 2. Complete Inventory of Recovered OTP Features

- **WhatsApp OTP delivery** via Meta WhatsApp Cloud API (`v21.0` configurable) with copy-code authentication template support.
- **Indian mobile number normalization** (`+91`, `91`, `0`-prefixed, and spaced 10-digit numbers normalized to canonical 10 digits `[6-9]\d{9}`).
- **Mobile number verification** (`POST /api/auth/phone/send-otp`, `POST /api/auth/phone/verify-otp`).
- **Mobile number + OTP login** (`POST /api/auth/login-otp`) and **verified-phone + password login** (`POST /api/auth/login` with `identifier`).
- **Password-optional & email-optional registration** (`POST /api/auth/register` when WhatsApp OTP is enabled).
- **OTP-based forgot & reset password** (`POST /api/auth/phone/reset-password`) with session revocation and `tokenVersion` increment.
- **Set password from Account Settings** (`POST /api/auth/set-password`, `SetPasswordCard.tsx`) for passwordless/Google-only customers.
- **Email linking for phone-only customers** (`PATCH /api/auth/profile`, `EditProfileModal.tsx`).
- **OTP resend cooldown (60s)**, **10-minute expiry**, **5-attempt lockout**, **OTP-specific validation**, and **per-IP / per-phone rate limiting**.
- **Server-controlled feature flag** (`ENABLE_WHATSAPP_OTP`, disabled by default) + `GET /api/auth/features` respected by all frontend auth flows.

---

## 3. Selective Integration Strategy

Instead of merging or cherry-picking the outdated branches, `origin/main` (`f100b1fade2c1e8afbfa5ea38b3de21df3cab6c6`) was kept as the authoritative baseline. Every OTP feature was selectively ported into `main`'s current controllers, routes, middleware, validation, and UI components while:
1. Preserving `main`'s password complexity policy (8–72 chars, uppercase, lowercase, digit, common-password & HIBP checks).
2. Preserving `main`'s `AuthPageShell`, `TurnstileWidget`, `GoogleAuthButton`, `loadFormDraft`/`saveFormDraft`, `resolveAdminLandingRoute`, `sanitizeLoginRedirect`, and cart/wishlist hydration.
3. Hardening OTP security (purpose binding, atomic `failedAttempts` & single-use consumption, admin OTP blocking, duplicate phone safety, feature flag gating, and production env validation).

---

## 4. Exact Files Changed & Reasons

### Backend (New & Modified)
- `backend/src/models/PhoneOtpToken.ts` *(new)*: Purpose-bound (`login`, `register`, `password_reset`, `set_password`, `phone_verify`), HMAC-SHA256 hashed OTP storage, 10-min TTL, 5-attempt lockout, `autoIndex: process.env.NODE_ENV !== "production"`.
- `backend/src/services/otpProvider.ts` *(new)*: Meta WhatsApp Cloud API provider with 10s `AbortController` timeout, no OTP logging, and `setProvider`/`resetProvider` for isolated tests.
- `backend/src/config/features.ts` *(modified)*: Added `isWhatsAppOtpEnabled()` (defaults to `false`) and `requireWhatsAppOtpEnabled` middleware (`503 WHATSAPP_OTP_DISABLED`).
- `backend/src/config/env.ts` *(modified)*: Added production/staging validation requiring `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID` whenever `ENABLE_WHATSAPP_OTP=true`.
- `backend/src/models/User.ts` *(modified)*: Made `email` optional (`required: false, sparse: true`) for phone-only registrations.
- `backend/src/utils/validation.ts` *(modified)*: Preserved `main` `passwordSchema` (with uppercase rule); updated `registerSchema` & `loginSchema`; added `sendPhoneOtpSchema`, `verifyPhoneOtpSchema`, `loginOtpSchema`, `phoneResetPasswordSchema`, `setPasswordSchema`.
- `backend/src/middleware/rateLimiters.ts` *(modified)*: Normalized phone keys in `loginAccountLimiter`; added `phoneOtpSendLimiter`, `phoneOtpSendAccountLimiter`, `verifyPhoneAccountLimiter`.
- `backend/src/controllers/authController.ts` *(modified)*: Added `getAuthFeatures`, `sendPhoneOtp`, `verifyPhoneOtp`, `loginWithOtp`, `resetPasswordWithPhoneOtp`, `setPassword`, `issueLoginSession`, `findUniqueUserByPhone`, `verifyAndConsumePhoneOtp`; updated `register`, `login`, `me`, `updateProfile`, `forgotPassword`, `verifyEmail`, `googleAuth`.
- `backend/src/routes/authRoutes.ts` *(modified)*: Added `GET /features` and feature-flagged/Turnstile/rate-limited OTP routes.
- `backend/src/tests/auth-phone-otp.test.ts` *(new)* & `backend/package.json` *(modified)*: Added comprehensive WhatsApp OTP test suite (`test:phone-otp`).
- `backend/src/tests/admin-customers-hardening.test.ts` *(modified)*: Updated 3 `user.email` call sites to `user.email || ""` for `IUser.email?: string` type safety.

### Frontend (New & Modified)
- `frontend/src/lib/phone.ts` *(new)*: `normalizeIndianPhone` and `extractApiError` helpers.
- `frontend/src/lib/useAuthFeatures.ts` *(new)*: Fetches and caches `GET /auth/features` (defaults to `whatsappOtpEnabled: false`).
- `frontend/src/store/useAuthStore.ts` *(modified)*: Added `hasPassword?: boolean` to `User`.
- `frontend/src/components/account/SetPasswordCard.tsx` *(new)*: Allows passwordless users to set a password via WhatsApp OTP when feature flag is enabled.
- `frontend/src/components/account/AccountHubClient.tsx` *(modified)*: Renders `SetPasswordCard`, handles optional `user.email`, and displays `Verified Account` for `emailVerified || phoneVerified`.
- `frontend/src/components/account/EditProfileModal.tsx` *(modified)*: Allows phone-only users to link an email address with verification.
- `frontend/src/app/(auth)/login/page.tsx` *(modified)*: Feature-flagged Password / WhatsApp OTP login toggle + `PASSWORD_NOT_SET` guidance.
- `frontend/src/app/(auth)/register/page.tsx` *(modified)*: Feature-flagged Email / WhatsApp Mobile signup + optional password + inline OTP verification.
- `frontend/src/app/(auth)/forgot-password/page.tsx` *(modified)*: Feature-flagged Email Link / WhatsApp OTP recovery.
- `frontend/src/tests/phoneOtp.test.ts` *(new)*: Unit tests for phone normalization, error extraction, feature-flag gating, and password complexity preservation.

---

## 5. Existing Functionality Preservation Matrix

| Existing Feature | Baseline Behavior (`origin/main`) | Post-Integration Behavior | Verification Result |
| --- | --- | --- | --- |
| **Email/password login & registration** | Email + password login, HIBP check, uppercase+lowercase+digit policy, email verification | Identical when flag is `false` or `true`; password policy untouched | Verified (`test:auth-hardening`, `test:auth-rate-limit`) |
| **Google OAuth & Admin linking** | Google ID token verification, admin password check on link, `INVALID_CREDENTIALS` for Google-only password login | Preserved; Google-only accounts never leak `PASSWORD_NOT_SET` | Verified (`test:google-auth` 5/5 passed, `test:phone-otp`) |
| **Turnstile CAPTCHA & Rate Limiting** | Fail-closed Turnstile + Upstash/Redis rate limiters | Preserved; OTP routes add Turnstile + per-IP/per-phone limiters | Verified (`test:captcha` 21/21, `test:auth-rate-limit`) |
| **Production Env Guard** | Fails closed on mock flags and missing prod secrets | Preserved; adds WhatsApp credential check when `ENABLE_WHATSAPP_OTP=true` | Verified (`test:prod-env` 26/26, `test:phone-otp`) |
| **Payments & Razorpay Isolation** | Strict signature verification & mock isolation | Untouched | Verified (`test:payment` 16/16 passed) |
| **Cloudflare R2 & Image Pipeline** | R2/Cloudinary provider routing & sync tooling | Untouched | Verified (`test:r2` 17/17 passed) |
| **Storefront, Cart, SEO & Builds** | Next.js 16 production build, 162 unit tests | 59 routes build cleanly; 166/166 unit tests pass | Verified (`next build`, `npm test` 166/166) |

---

## 6. Security Review

- **Cryptographic OTPs & Hashed Storage:** `crypto.randomInt(100000, 1000000)` stored as HMAC-SHA256 (`hashOtp` keyed by `JWT_ACCESS_SECRET`), compared with `crypto.timingSafeEqual`.
- **Purpose Binding:** Every `PhoneOtpToken` is bound to `purpose` (`login`, `register`, `password_reset`, `set_password`, `phone_verify`), preventing cross-purpose token reuse.
- **Atomic Single-Use & Lockout:** Both `failedAttempts` increment (lockout at 5) and `usedAt` consumption use atomic `PhoneOtpToken.findOneAndUpdate`, preventing concurrent verification race conditions and replay attacks.
- **Admin Protection:** `ADMIN` and `SUPER_ADMIN` accounts are blocked from `sendPhoneOtp` (`login`/`password_reset`), `loginWithOtp`, and `resetPasswordWithPhoneOtp`.
- **Duplicate Phone & Enumeration Resistance:** `findUniqueUserByPhone` rejects legacy duplicate phone matches (`409 DUPLICATE_PHONE_ACCOUNT`); `sendPhoneOtp` returns generic 200 responses for unknown/inactive/admin numbers without calling Meta API.
- **Session Revocation:** `resetPasswordWithPhoneOtp` increments `tokenVersion` and revokes all active `Session` documents.
- **Unverified Phone Protection:** Phone+password login is rejected when `phoneVerified === false`; registrations never auto-mark `phoneVerified: true`.

---

## 7. Database Compatibility & Migration Requirements

- **No production migrations were executed.**
- **`PhoneOtpToken` indexes** (`{ expiresAt: 1 }` TTL, `{ phone: 1, purpose: 1, createdAt: -1 }`, `{ userId: 1 }`) have `autoIndex: process.env.NODE_ENV !== "production"` so production deployments will not run unapproved index builds.
- **Required Production MongoDB Migration (before enabling `ENABLE_WHATSAPP_OTP=true`):**
  1. Existing `users.email_1` unique index is non-sparse and will reject >1 phone-only user with `E11000 duplicate key error ... { email: null }`.
  2. Before enabling phone-only registration in production, run an approved maintenance script to drop `email_1` and recreate `{ email: 1 }` with `{ unique: true, sparse: true }` (in background/rolling index build), and create the `phoneotptokens` indexes.

---

## 8. API Endpoints

| Method & Path | Auth | Feature Flag | Purpose |
| --- | --- | --- | --- |
| `GET /api/auth/features` | Public | Always available | Returns `{ whatsappOtpEnabled: boolean }` |
| `POST /api/auth/phone/send-otp` | Public (+ optional session for `set_password`) | Required | Sends 6-digit WhatsApp OTP with 60s cooldown & purpose binding |
| `POST /api/auth/phone/verify-otp` | Public | Required | Verifies phone OTP (`register` / `phone_verify`) & sets `phoneVerified: true` |
| `POST /api/auth/login-otp` | Public | Required | Passwordless login via WhatsApp OTP (`login` purpose) |
| `POST /api/auth/phone/reset-password` | Public | Required | Resets password via WhatsApp OTP (`password_reset`) & revokes sessions |
| `POST /api/auth/set-password` | `requireAuth` | Required | Sets initial password for passwordless/Google-only accounts (`set_password`) |

---

## 9. UI Screenshots & Accessibility

Playwright verification against the Next.js production build confirmed:
- When `whatsappOtpEnabled: false`, OTP toggles and options are completely hidden (`ui-login-otp-disabled.png`).
- When `whatsappOtpEnabled: true`, Login (`ui-login-otp-enabled.png`), Register (`ui-register-whatsapp-mobile.png`), and Forgot Password (`ui-forgot-password-otp.png`) render accessible `h1`, `main#main-content`, and label-associated inputs.

---

## 10. Complete Test Results

- `backend` `npm run test:phone-otp`: **Passed** (All 8 test groups passed, isolated DB, mocked `otpProvider`).
- `backend` `npm run test:auth-hardening`: **Passed** (14/14).
- `backend` `npm run test:google-auth`: **Passed** (5/5).
- `backend` `npm run test:auth-rate-limit`: **Passed**.
- `backend` `npm run test:captcha`: **Passed** (21/21).
- `backend` `npm run test:admin-customers`: **Passed**.
- `backend` `npm run test:prod-env`: **Passed** (26/26).
- `backend` `npm run test:r2`: **Passed** (17/17).
- `backend` `npm run test:payment`: **Passed** (16/16).
- `backend` `npm run build` (`tsc`): **Passed** (0 errors).
- `frontend` `npm test`: **Passed** (166/166, including 4 new `phoneOtp.test.ts` tests).
- `frontend` `npx tsc --noEmit` & `npm run lint`: **Passed** (0 errors, 15 pre-existing warnings).
- `frontend` `npm run build` (`next build`): **Passed** (59 routes built).
- `npm audit --omit=dev` (backend & frontend): **0 vulnerabilities**.
- Playwright E2E + Accessibility (`otp-e2e.mjs` against `next start`): **Passed** (4 screenshots captured).
- *Note on baseline `main` tests:* Pre-existing `test:auth-verification` (`auth-email-verification-and-reset.test.ts` on `main`) fails on `main`'s common-password check, and pre-existing `upload-security-validation.test.ts` 2.3 has an Atlas connection-buffering race on `main` (both observed on baseline `main` prior to OTP edits).

---

## 11. WhatsApp Configuration & Production Activation Procedure

### Meta Business & Template Requirements
1. **Meta App & WhatsApp Business Account (WABA):** System User permanent access token (`WHATSAPP_ACCESS_TOKEN`) with `whatsapp_business_messaging` permission and registered Phone Number ID (`WHATSAPP_PHONE_NUMBER_ID`).
2. **Approved Authentication Template:** Create a Meta `AUTHENTICATION` template (default name `otp_verification`, language `en`) with a 1-parameter body (`{{1}}`) and a copy-code URL button (`index: "0"`).

### Render Environment Variable Checklist
- `ENABLE_WHATSAPP_OTP=false` *(keep `false` until migration + Meta template are verified)*
- `WHATSAPP_ACCESS_TOKEN=<meta_system_user_token>`
- `WHATSAPP_PHONE_NUMBER_ID=<meta_phone_number_id>`
- `WHATSAPP_OTP_TEMPLATE_NAME=otp_verification`
- `WHATSAPP_OTP_TEMPLATE_LANG=en`
- `WHATSAPP_GRAPH_API_VERSION=v21.0`
- `WHATSAPP_OTP_TEMPLATE_HAS_URL_BUTTON=true`

### Activation Procedure
1. Deploy this branch with `ENABLE_WHATSAPP_OTP=false` (existing auth works identically; OTP routes return `503`).
2. Run the approved MongoDB index migration (`users.email_1` sparse unique + `phoneotptokens` indexes).
3. Configure and verify the Meta WhatsApp template and Render environment variables.
4. Set `ENABLE_WHATSAPP_OTP=true` on Render and redeploy; `validateProductionEnv()` will verify credentials at boot.

---

## 12. Remaining Limitations & Merge Readiness Verdict

- **Limitation:** Real Meta Cloud API delivery is not exercised in automated tests (mocked via `otpService.setProvider`); perform a single live smoke test on staging with a real test number before enabling in production.
- **Verdict:** **READY TO MERGE** (`ENABLE_WHATSAPP_OTP` is disabled by default, all OTP security controls and regression tests pass, and zero unrelated features were regressed).
