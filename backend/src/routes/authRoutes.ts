import { Router } from "express";
import {
  register,
  login,
  refresh,
  logout,
  me,
  updateProfile,
  forgotPassword,
  resetPassword,
  verifyEmail,
  resendVerification,
  googleAuth,
  getAuthFeatures,
  sendPhoneOtp,
  verifyPhoneOtp,
  sendEnrollPhoneOtp,
  verifyEnrollPhoneOtp,
  loginWithOtp,
  resetPasswordWithPhoneOtp,
  sendSetPasswordOtp,
  setPassword,
  listSessions,
  revokeSession,
  revokeOtherSessions,
} from "../controllers/authController";
import { requireAuth } from "../middleware/auth";
import { requireTurnstile } from "../middleware/turnstile";
import { requireWhatsAppOtpEnabled } from "../config/features";
import {
  loginLimiter,
  loginAccountLimiter,
  registerLimiter,
  verifyLimiter,
  verifyAccountLimiter,
  forgotPasswordLimiter,
  resetPasswordLimiter,
  refreshLimiter,
  logoutLimiter,
  phoneOtpSendLimiter,
  phoneOtpSendAccountLimiter,
  verifyPhoneAccountLimiter,
} from "../middleware/rateLimiters";
import { cookieOriginGuard } from "../middleware/cookieOriginGuard";

const router = Router();

router.post("/register", cookieOriginGuard, registerLimiter, requireTurnstile("register"), register);
router.post(
  "/login",
  cookieOriginGuard,
  loginLimiter,
  loginAccountLimiter,
  requireTurnstile("login"),
  login
);
router.post("/refresh", cookieOriginGuard, refreshLimiter, refresh);
router.post("/logout", cookieOriginGuard, logoutLimiter, logout);
router.get("/me", requireAuth, me);
router.get("/sessions", refreshLimiter, requireAuth, listSessions);
router.post("/sessions/revoke-others", cookieOriginGuard, requireAuth, logoutLimiter, revokeOtherSessions);
router.delete("/sessions/:id", cookieOriginGuard, requireAuth, logoutLimiter, revokeSession);
router.patch("/profile", cookieOriginGuard, requireAuth, updateProfile);
router.put("/profile", cookieOriginGuard, requireAuth, updateProfile);
router.post(
  "/forgot-password",
  cookieOriginGuard,
  forgotPasswordLimiter,
  requireTurnstile("forgot_password"),
  forgotPassword
);
router.post(
  "/reset-password",
  cookieOriginGuard,
  resetPasswordLimiter,
  requireTurnstile("reset_password"),
  resetPassword
);
router.post(
  "/verify-email",
  cookieOriginGuard,
  verifyLimiter,
  verifyAccountLimiter,
  requireTurnstile("verify_email", { skipIf: (req) => Boolean(req.body?.token) }),
  verifyEmail
);
router.post(
  "/resend-verification",
  cookieOriginGuard,
  verifyLimiter,
  verifyAccountLimiter,
  requireTurnstile("resend_verification"),
  resendVerification
);
router.post(
  "/google",
  cookieOriginGuard,
  loginLimiter,
  requireTurnstile("google", { skipIf: (req) => Boolean(req.body?.credential) }),
  googleAuth
);
router.get("/features", getAuthFeatures);
router.post(
  "/phone/send-otp",
  cookieOriginGuard,
  requireWhatsAppOtpEnabled,
  phoneOtpSendLimiter,
  phoneOtpSendAccountLimiter,
  requireTurnstile("phone_send_otp"),
  sendPhoneOtp
);
router.post(
  "/phone/verify-otp",
  cookieOriginGuard,
  requireWhatsAppOtpEnabled,
  verifyLimiter,
  verifyPhoneAccountLimiter,
  requireTurnstile("phone_verify_otp"),
  verifyPhoneOtp
);
router.post(
  "/login-otp",
  cookieOriginGuard,
  requireWhatsAppOtpEnabled,
  loginLimiter,
  loginAccountLimiter,
  requireTurnstile("login_otp"),
  loginWithOtp
);
router.post(
  "/phone/reset-password",
  cookieOriginGuard,
  requireWhatsAppOtpEnabled,
  resetPasswordLimiter,
  verifyPhoneAccountLimiter,
  requireTurnstile("phone_reset_password"),
  resetPasswordWithPhoneOtp
);
router.post(
  "/phone/enroll/send-otp",
  cookieOriginGuard,
  requireWhatsAppOtpEnabled,
  requireAuth,
  phoneOtpSendLimiter,
  phoneOtpSendAccountLimiter,
  requireTurnstile("phone_enroll_send_otp"),
  sendEnrollPhoneOtp
);
router.post(
  "/phone/enroll/verify-otp",
  cookieOriginGuard,
  requireWhatsAppOtpEnabled,
  requireAuth,
  verifyLimiter,
  verifyPhoneAccountLimiter,
  requireTurnstile("phone_enroll_verify_otp"),
  verifyEnrollPhoneOtp
);
router.post(
  "/set-password/send-otp",
  cookieOriginGuard,
  requireWhatsAppOtpEnabled,
  requireAuth,
  phoneOtpSendLimiter,
  phoneOtpSendAccountLimiter,
  requireTurnstile("set_password_send_otp"),
  sendSetPasswordOtp
);
router.post(
  "/set-password",
  cookieOriginGuard,
  requireWhatsAppOtpEnabled,
  requireAuth,
  resetPasswordLimiter,
  verifyPhoneAccountLimiter,
  requireTurnstile("set_password"),
  setPassword
);

export default router;