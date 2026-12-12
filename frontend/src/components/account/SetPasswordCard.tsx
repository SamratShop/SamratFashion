"use client";

import { useState, useEffect } from "react";
import { Lock, Loader2, MessageCircle, RotateCw, Eye, EyeOff, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";
import { normalizeIndianPhone, extractApiError } from "@/lib/phone";
import { useAuthFeatures } from "@/lib/useAuthFeatures";

export function SetPasswordCard() {
  const { user, setUser } = useAuthStore();
  const { whatsappOtpEnabled } = useAuthFeatures();
  const [phone, setPhone] = useState(user?.phone || "");
  const [otpSent, setOtpSent] = useState(false);
  const [otp, setOtp] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [apiError, setApiError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const captchaRequired = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);

  useEffect(() => {
    if (user?.phone && !phone) {
      setPhone(user.phone);
    }
  }, [user?.phone, phone]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  if (!whatsappOtpEnabled || !user || user.hasPassword !== false) {
    return null;
  }

  const handleSendOtp = async () => {
    const canonicalPhone = normalizeIndianPhone(phone);
    if (!canonicalPhone) {
      setApiError("Please enter a valid 10-digit Indian mobile number.");
      return;
    }
    if (resendCooldown > 0) return;
    if (captchaRequired && !captchaToken) {
      setApiError("Please complete the CAPTCHA verification and try again.");
      return;
    }

    try {
      setIsLoading(true);
      setApiError("");
      await api.post("/auth/phone/send-otp", {
        phone: canonicalPhone,
        purpose: "set_password",
        captchaToken: captchaToken || undefined,
      });
      setOtpSent(true);
      setResendCooldown(60);
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
    } catch (error: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
      setApiError(extractApiError(error, "Failed to send WhatsApp OTP. Please try again."));
    } finally {
      setIsLoading(false);
    }
  };

  const handleSetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const canonicalPhone = normalizeIndianPhone(phone);
    if (!canonicalPhone) {
      setApiError("Please enter a valid 10-digit Indian mobile number.");
      return;
    }
    if (!/^\d{6}$/.test(otp.trim())) {
      setApiError("Please enter the 6-digit OTP sent to your WhatsApp.");
      return;
    }
    if (
      newPassword.length < 8 ||
      !/[A-Z]/.test(newPassword) ||
      !/[a-z]/.test(newPassword) ||
      !/[0-9]/.test(newPassword)
    ) {
      setApiError(
        "Password must be at least 8 characters with 1 uppercase letter, 1 lowercase letter, and 1 number."
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      setApiError("Passwords do not match.");
      return;
    }
    if (captchaRequired && !captchaToken) {
      setApiError("Please complete the CAPTCHA verification and try again.");
      return;
    }

    try {
      setIsLoading(true);
      setApiError("");
      const res = await api.post("/auth/set-password", {
        phone: canonicalPhone,
        otp: otp.trim(),
        newPassword,
        captchaToken: captchaToken || undefined,
      });
      if (res.data?.success) {
        setSuccessMessage(
          "Password set successfully! You can now sign in with either password or WhatsApp OTP."
        );
        setUser({
          ...user,
          phone: canonicalPhone,
          phoneVerified: true,
          hasPassword: true,
        });
      }
    } catch (error: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
      setApiError(extractApiError(error, "Failed to set password. Please try again."));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <section className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
          <Lock className="w-5 h-5" />
        </div>
        <div>
          <h2 className="font-headline-sm text-lg font-bold text-on-surface">
            Set Account Password
          </h2>
          <p className="text-xs text-on-surface-variant mt-0.5 max-w-[65ch]">
            Your account does not have a password yet. Verify a WhatsApp OTP to set a password for password-based sign in.
          </p>
        </div>
      </div>

      {successMessage ? (
        <div className="p-3 bg-green-50 text-green-700 border border-green-200 rounded-lg text-sm flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" />
          <span>{successMessage}</span>
        </div>
      ) : (
        <form onSubmit={handleSetPassword} className="space-y-4 max-w-md">
          {apiError && (
            <div className="p-3 text-sm bg-red-50 text-red-500 border border-red-200 rounded-md">
              {apiError}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-sm font-medium" htmlFor="set-password-phone">
              Mobile Number
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-on-surface-variant font-medium">
                  +91
                </span>
                <input
                  id="set-password-phone"
                  type="tel"
                  inputMode="numeric"
                  disabled={Boolean(user.phone) && otpSent}
                  placeholder="9876543210"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="flex h-11 w-full rounded-md border border-input bg-background pl-12 pr-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                />
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={isLoading || resendCooldown > 0}
                onClick={handleSendOtp}
                className="h-11 px-4 text-xs font-semibold shrink-0 active:scale-[0.97] transition-transform duration-150"
              >
                {isLoading && !otpSent ? (
                  <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
                ) : (
                  <MessageCircle className="h-4 w-4 mr-1.5" />
                )}
                {resendCooldown > 0 ? (
                  <span className="tabular-nums">Resend in {resendCooldown}s</span>
                ) : otpSent ? (
                  "Resend OTP"
                ) : (
                  "Send OTP"
                )}
              </Button>
            </div>
          </div>

          {otpSent && (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-sm font-medium" htmlFor="set-password-otp">
                    WhatsApp OTP
                  </label>
                  <button
                    type="button"
                    disabled={isLoading || resendCooldown > 0}
                    onClick={handleSendOtp}
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline disabled:opacity-50"
                  >
                    <RotateCw className="h-3 w-3" />
                    <span className="tabular-nums">
                      {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : "Resend OTP"}
                    </span>
                  </button>
                </div>
                <input
                  id="set-password-otp"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="Enter 6-digit OTP"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm tracking-[0.25em] font-mono tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="set-password-new">
                  New Password
                </label>
                <div className="relative">
                  <input
                    id="set-password-new"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    placeholder="At least 8 characters"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 pr-12 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-0 top-1/2 -translate-y-1/2 inline-flex h-11 w-11 items-center justify-center text-on-surface-variant hover:text-foreground transition-colors"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="set-password-confirm">
                  Confirm Password
                </label>
                <input
                  id="set-password-confirm"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="Re-enter your password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>
            </>
          )}

          <TurnstileWidget
            action="set_password"
            resetKey={captchaResetKey}
            onToken={setCaptchaToken}
            onExpire={() => setCaptchaToken("")}
            onError={(message) => setApiError(message)}
          />

          {otpSent && (
            <Button
              type="submit"
              variant="cobalt"
              className="h-11 px-6 font-sans uppercase tracking-wider font-bold text-xs active:scale-[0.97] transition-transform duration-150"
              disabled={isLoading}
            >
              {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Save Password
            </Button>
          )}
        </form>
      )}
    </section>
  );
}
