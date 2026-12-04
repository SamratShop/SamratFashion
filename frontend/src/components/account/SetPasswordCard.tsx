"use client";

import { useState, useEffect } from "react";
import { Lock, Loader2, MessageCircle, RotateCw, Eye, EyeOff, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";
import { normalizeIndianPhone, extractApiError } from "@/lib/phone";

export function SetPasswordCard() {
  const { user, setUser } = useAuthStore();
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

  if (!user || user.hasPassword !== false) {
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
    if (newPassword.length < 8 || !/[a-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      setApiError("Password must be at least 8 characters with 1 lowercase letter and 1 number.");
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
        setSuccessMessage("Password set successfully! You can now sign in with either password or OTP.");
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
            Your account currently uses WhatsApp OTP login only. Verify a WhatsApp OTP to set a password for password-based sign in.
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
            <input
              id="set-password-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              disabled={otpSent || Boolean(user.phone)}
              placeholder="9876543210"
              className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 disabled:cursor-not-allowed"
            />
          </div>

          {otpSent && (
            <>
              <div className="p-3 bg-green-50/80 border border-green-200 rounded-md text-xs text-green-800 flex items-center gap-2">
                <MessageCircle className="h-4 w-4 shrink-0 text-green-700" />
                <span>WhatsApp par OTP bheja gaya hai, WhatsApp check karo</span>
              </div>

              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="set-password-otp">
                  6-Digit OTP
                </label>
                <input
                  id="set-password-otp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
                  placeholder="123456"
                  className="flex h-12 w-full rounded-md border border-input bg-background px-3 py-2 text-center text-lg font-mono tracking-[0.3em] sm:tracking-[0.45em] font-bold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="••••••••"
                    className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="text-xs text-on-surface-variant">
                  Must be at least 8 characters with 1 lowercase letter and 1 number.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="set-password-confirm">
                  Confirm Password
                </label>
                <input
                  id="set-password-confirm"
                  type={showPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••"
                  className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>
            </>
          )}

          <TurnstileWidget
            action={otpSent ? "set_password" : "phone_send_otp"}
            resetKey={captchaResetKey}
            onToken={setCaptchaToken}
            onExpire={() => setCaptchaToken("")}
            onError={(message) => setApiError(message)}
          />

          {!otpSent ? (
            <Button
              type="button"
              onClick={handleSendOtp}
              className="h-10 font-semibold text-sm active:scale-[0.98] transition-[transform,background-color] duration-150"
              disabled={isLoading}
            >
              {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <MessageCircle className="h-4 w-4 mr-2" />}
              Send WhatsApp OTP
            </Button>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                className="h-10 font-semibold text-sm active:scale-[0.98] transition-[transform,background-color] duration-150"
                disabled={isLoading}
              >
                {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                Set Password
              </Button>
              <button
                type="button"
                onClick={handleSendOtp}
                disabled={resendCooldown > 0 || isLoading}
                className="text-xs font-medium text-primary hover:underline disabled:text-muted-foreground disabled:no-underline flex items-center gap-1 tabular-nums"
              >
                <RotateCw className="h-3 w-3" />
                {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : "Resend OTP"}
              </button>
            </div>
          )}
        </form>
      )}
    </section>
  );
}
