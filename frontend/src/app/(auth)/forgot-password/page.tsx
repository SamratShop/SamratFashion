"use client";

import { useState, useEffect, useRef } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import Link from "next/link";
import { Loader2, Mail, MessageCircle, RotateCw, Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { AuthPageShell } from "@/components/auth/AuthPageShell";
import { api } from "@/lib/api";
import { loadFormDraft, saveFormDraft, clearFormDraft } from "@/lib/formDraft";
import { normalizeIndianPhone, extractApiError } from "@/lib/phone";
import { useAuthFeatures } from "@/lib/useAuthFeatures";

const forgotPasswordSchema = z.object({
  email: z.string().email("Invalid email address"),
});

type ForgotPasswordFormValues = z.infer<typeof forgotPasswordSchema>;

export default function ForgotPasswordPage() {
  const { whatsappOtpEnabled } = useAuthFeatures();
  const [recoveryMode, setRecoveryMode] = useState<"email" | "otp">("email");
  const [phone, setPhone] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otp, setOtp] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [successMessage, setSuccessMessage] = useState("");
  const [devResetUrl, setDevResetUrl] = useState("");
  const [apiError, setApiError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const captchaRequired = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (!whatsappOtpEnabled && recoveryMode === "otp") {
      setRecoveryMode("email");
    }
  }, [whatsappOtpEnabled, recoveryMode]);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<ForgotPasswordFormValues>({
    resolver: zodResolver(forgotPasswordSchema),
  });

  const hasRestoredDraftRef = useRef(false);

  useEffect(() => {
    const draft = loadFormDraft<{ email?: string }>("auth_forgot_password");
    if (draft?.email) {
      setValue("email", draft.email);
    }
    hasRestoredDraftRef.current = true;
  }, [setValue]);

  useEffect(() => {
    const subscription = watch((values) => {
      if (!hasRestoredDraftRef.current) return;
      saveFormDraft("auth_forgot_password", { email: values.email || "" });
    });
    return () => subscription.unsubscribe();
  }, [watch]);

  const onSubmit = async (data: ForgotPasswordFormValues) => {
    if (captchaRequired && !captchaToken) {
      setApiError("CAPTCHA verification is still loading. Please wait a moment and try again.");
      return;
    }

    try {
      setIsLoading(true);
      setApiError("");
      setSuccessMessage("");
      setDevResetUrl("");

      const response = await api.post("/auth/forgot-password", {
        ...data,
        captchaToken: captchaToken || undefined,
      });
      
      if (response.data.success) {
        clearFormDraft("auth_forgot_password");
        setSuccessMessage(response.data.message);
        if (process.env.NODE_ENV !== "production") {
          const resetToken = response.data.data?.resetToken;
          if (typeof resetToken === "string" && resetToken) {
            const localResetUrl = new URL("/reset-password", window.location.origin);
            localResetUrl.searchParams.set("token", resetToken);
            setDevResetUrl(localResetUrl.toString());
          } else if (typeof response.data.data?.resetUrl === "string") {
            setDevResetUrl(response.data.data.resetUrl);
          }
        }
      }
    } catch (error: unknown) {
      // Turnstile tokens are single-use; request a fresh one after any failure.
      setCaptchaToken("");
      setCaptchaResetKey((key) => key + 1);
      let msg = "An unexpected error occurred. Please try again.";
      if (error && typeof error === "object" && "response" in error) {
        const resp = error.response;
        if (resp && typeof resp === "object" && "data" in resp) {
          const dataObj = resp.data;
          if (dataObj && typeof dataObj === "object" && "message" in dataObj && typeof dataObj.message === "string") {
            msg = dataObj.message;
          }
        }
      } else if (error instanceof Error) {
        msg = error.message;
      }
      setApiError(msg);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSendResetOtp = async () => {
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
        purpose: "password_reset",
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

  const handleResetWithOtp = async (e: React.FormEvent) => {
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
      const res = await api.post("/auth/phone/reset-password", {
        phone: canonicalPhone,
        otp: otp.trim(),
        newPassword,
        captchaToken: captchaToken || undefined,
      });
      if (res.data?.success) {
        setSuccessMessage(res.data?.message || "Password reset successful. Please sign in.");
      }
    } catch (error: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
      setApiError(extractApiError(error, "Failed to reset password. Please try again."));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthPageShell backHref="/" backLabel="Back to store">
      <div className="w-full max-w-md bg-surface-container-lowest border border-outline-variant/40 rounded-xl shadow-sm overflow-hidden">
        <div className="p-8 space-y-6">
          <div className="text-center space-y-2">
            <p className="font-sans text-xs uppercase tracking-[0.08em] text-primary font-bold">VIRASAT CLUB // SECURITY</p>
            <h1 className="text-2xl sm:text-3xl font-bold font-headline-lg uppercase tracking-tight text-on-surface">
              RESET PASSWORD
            </h1>
            <p className="text-xs font-sans text-on-surface-variant">
              {whatsappOtpEnabled
                ? "RECOVER YOUR ACCOUNT VIA EMAIL OR WHATSAPP OTP"
                : "ENTER YOUR ACCOUNT EMAIL TO RECEIVE PASSWORD RECOVERY INSTRUCTIONS"}
            </p>
          </div>

          {!successMessage && whatsappOtpEnabled && (
            <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-surface-container-low p-1 border border-outline-variant/30">
              <button
                type="button"
                onClick={() => {
                  setRecoveryMode("email");
                  setApiError("");
                }}
                className={`inline-flex items-center justify-center gap-1.5 h-9 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  recoveryMode === "email"
                    ? "bg-surface-container-lowest text-on-surface shadow-xs"
                    : "text-on-surface-variant hover:text-on-surface"
                }`}
              >
                <Mail className="h-3.5 w-3.5" />
                Email Link
              </button>
              <button
                type="button"
                onClick={() => {
                  setRecoveryMode("otp");
                  setApiError("");
                }}
                className={`inline-flex items-center justify-center gap-1.5 h-9 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  recoveryMode === "otp"
                    ? "bg-surface-container-lowest text-on-surface shadow-xs"
                    : "text-on-surface-variant hover:text-on-surface"
                }`}
              >
                <MessageCircle className="h-3.5 w-3.5" />
                WhatsApp OTP
              </button>
            </div>
          )}

          {successMessage ? (
            <div className="space-y-6 text-center">
              <div className="p-4 bg-green-50 text-green-700 border border-green-200 rounded-md text-sm">
                {successMessage}
              </div>
              {devResetUrl && process.env.NODE_ENV !== "production" && (
                <div className="p-4 bg-primary/10 border border-primary/20 rounded-lg text-left space-y-2">
                  <div className="text-xs font-sans font-bold text-primary uppercase flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-primary animate-pulse" />
                    Development Direct Link
                  </div>
                  <p className="text-xs text-on-surface-variant">
                    In local dev/mock mode, click below to open the reset password screen immediately:
                  </p>
                  <Link
                    href={devResetUrl}
                    className="inline-block text-xs font-semibold text-primary underline break-all hover:text-primary/80"
                  >
                    {devResetUrl}
                  </Link>
                </div>
              )}
              {!devResetUrl && process.env.NODE_ENV !== "production" && (
                <p className="text-xs text-on-surface-variant">
                  No local reset link was returned. Confirm this email belongs to an active account, then check the
                  browser Network response and backend email logs.
                </p>
              )}
              <Link href="/login" className="block w-full">
                <Button className="w-full" variant="outline">Return to Sign In</Button>
              </Link>
            </div>
          ) : recoveryMode === "otp" && whatsappOtpEnabled ? (
            <form onSubmit={handleResetWithOtp} className="space-y-4">
              {apiError && (
                <div className="p-3 text-sm bg-red-50 text-red-500 border border-red-200 rounded-md">
                  {apiError}
                </div>
              )}

              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="reset-phone">
                  Mobile Number
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-on-surface-variant font-medium">
                    +91
                  </span>
                  <input
                    id="reset-phone"
                    type="tel"
                    inputMode="numeric"
                    placeholder="9876543210"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="flex h-11 w-full rounded-md border border-input bg-background pl-12 pr-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
              </div>

              {otpSent && (
                <>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-sm font-medium" htmlFor="reset-otp">
                        6-Digit WhatsApp OTP
                      </label>
                      <button
                        type="button"
                        disabled={isLoading || resendCooldown > 0}
                        onClick={handleSendResetOtp}
                        className="inline-flex items-center gap-1 text-xs text-primary hover:underline disabled:opacity-50"
                      >
                        <RotateCw className="h-3 w-3" />
                        <span className="tabular-nums">
                          {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : "Resend OTP"}
                        </span>
                      </button>
                    </div>
                    <input
                      id="reset-otp"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      placeholder="123456"
                      value={otp}
                      onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                      className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm tracking-[0.25em] font-mono tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-sm font-medium" htmlFor="reset-new-password">
                      New Password
                    </label>
                    <div className="relative">
                      <input
                        id="reset-new-password"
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
                    <p className="text-[11px] text-on-surface-variant">
                      Must include 1 uppercase letter, 1 lowercase letter, and 1 number.
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-sm font-medium" htmlFor="reset-confirm-password">
                      Confirm Password
                    </label>
                    <input
                      id="reset-confirm-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      placeholder="Re-enter new password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>
                </>
              )}

              <TurnstileWidget
                action={otpSent ? "phone_reset_password" : "phone_send_otp"}
                resetKey={captchaResetKey}
                onToken={setCaptchaToken}
                onExpire={() => setCaptchaToken("")}
                onError={(message) => setApiError(message)}
              />

              {!otpSent ? (
                <Button
                  type="button"
                  onClick={handleSendResetOtp}
                  className="w-full h-11 active:scale-[0.97] transition-transform duration-150"
                  disabled={isLoading}
                >
                  {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <MessageCircle className="h-4 w-4 mr-2" />}
                  Send WhatsApp OTP
                </Button>
              ) : (
                <Button
                  type="submit"
                  className="w-full h-11 active:scale-[0.97] transition-transform duration-150"
                  disabled={isLoading}
                >
                  {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                  Reset Password
                </Button>
              )}
            </form>
          ) : (
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
              {apiError && (
                <div className="p-3 text-sm bg-red-50 text-red-500 border border-red-200 rounded-md">
                  {apiError}
                </div>
              )}

              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="email">
                  Email Address
                </label>
                <input
                  id="email"
                  type="email"
                  placeholder="name@example.com"
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  {...register("email")}
                />
                {errors.email && (
                  <p className="text-xs text-red-500">{errors.email.message}</p>
                )}
              </div>

              <TurnstileWidget
                action="forgot_password"
                resetKey={captchaResetKey}
                onToken={setCaptchaToken}
                onExpire={() => setCaptchaToken("")}
                onError={(message) => setApiError(message)}
              />

              <Button type="submit" className="w-full h-11" disabled={isLoading}>
                {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                Send Reset Link
              </Button>
            </form>
          )}

          <div className="mt-8 text-center text-sm text-on-surface-variant">
            Remember your password?{" "}
            <Link
              href="/login"
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              Back to login
            </Link>
          </div>
        </div>
      </div>
    </AuthPageShell>
  );
}
