"use client";

import { useState, useEffect, useRef } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import Link from "next/link";
import { Loader2, MessageCircle, RotateCw, Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { AuthPageShell } from "@/components/auth/AuthPageShell";
import { api } from "@/lib/api";
import { loadFormDraft, saveFormDraft, clearFormDraft } from "@/lib/formDraft";
import { normalizeIndianPhone, extractApiError } from "@/lib/phone";

const forgotPasswordSchema = z.object({
  email: z.string().email("Invalid email address"),
});

const phoneResetSchema = z.object({
  otp: z.string().trim().regex(/^\d{6}$/, "Please enter the 6-digit OTP"),
  newPassword: z
    .string()
    .min(8, "Password must be at least 8 characters long")
    .max(72, "Password must be at most 72 characters long")
    .regex(/[a-z]/, "Password must contain at least one lowercase letter")
    .regex(/[0-9]/, "Password must contain at least one number"),
  confirmPassword: z.string(),
}).refine((data) => data.newPassword === data.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"],
});

type ForgotPasswordFormValues = z.infer<typeof forgotPasswordSchema>;
type PhoneResetFormValues = z.infer<typeof phoneResetSchema>;

export default function ForgotPasswordPage() {
  const [successMessage, setSuccessMessage] = useState("");
  const [devResetUrl, setDevResetUrl] = useState("");
  const [apiError, setApiError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const captchaRequired = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);

  // Email vs WhatsApp OTP recovery mode
  const [resetMode, setResetMode] = useState<"email" | "phone">("email");
  const [phoneInput, setPhoneInput] = useState("");
  const [phoneOtpSent, setPhoneOtpSent] = useState(false);
  const [phoneResendCooldown, setPhoneResendCooldown] = useState(0);
  const [showNewPassword, setShowNewPassword] = useState(false);

  useEffect(() => {
    if (phoneResendCooldown <= 0) return;
    const timer = setInterval(() => {
      setPhoneResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [phoneResendCooldown]);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<ForgotPasswordFormValues>({
    resolver: zodResolver(forgotPasswordSchema),
  });

  const {
    register: registerPhoneReset,
    handleSubmit: handlePhoneResetSubmit,
    formState: { errors: phoneResetErrors },
  } = useForm<PhoneResetFormValues>({
    resolver: zodResolver(phoneResetSchema),
  });

  const handleSendPhoneResetOtp = async () => {
    const canonicalPhone = normalizeIndianPhone(phoneInput);
    if (!canonicalPhone) {
      setApiError("Please enter a valid 10-digit Indian mobile number.");
      return;
    }
    if (phoneResendCooldown > 0) return;
    if (captchaRequired && !captchaToken) {
      setApiError("CAPTCHA verification is still loading. Please wait a moment and try again.");
      return;
    }

    try {
      setIsLoading(true);
      setApiError("");
      await api.post("/auth/phone/send-otp", {
        phone: canonicalPhone,
        captchaToken: captchaToken || undefined,
      });
      setPhoneOtpSent(true);
      setPhoneResendCooldown(60);
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
    } catch (error: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
      setApiError(extractApiError(error, "Failed to send OTP. Please try again."));
    } finally {
      setIsLoading(false);
    }
  };

  const onPhoneResetSubmit = async (data: PhoneResetFormValues) => {
    const canonicalPhone = normalizeIndianPhone(phoneInput);
    if (!canonicalPhone) {
      setApiError("Please enter a valid 10-digit Indian mobile number.");
      return;
    }
    if (captchaRequired && !captchaToken) {
      setApiError("CAPTCHA verification is still loading. Please wait a moment and try again.");
      return;
    }

    try {
      setIsLoading(true);
      setApiError("");
      const response = await api.post("/auth/phone/reset-password", {
        phone: canonicalPhone,
        otp: data.otp.trim(),
        newPassword: data.newPassword,
        captchaToken: captchaToken || undefined,
      });
      if (response.data.success) {
        setSuccessMessage(response.data.message || "Password reset successful. Please sign in.");
      }
    } catch (error: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
      setApiError(extractApiError(error));
    } finally {
      setIsLoading(false);
    }
  };

  const switchResetMode = (mode: "email" | "phone") => {
    if (mode === resetMode) return;
    setResetMode(mode);
    setApiError("");
    setSuccessMessage("");
    setCaptchaToken("");
    setCaptchaResetKey((k) => k + 1);
  };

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
        const resetToken = response.data.data?.resetToken;
        if (typeof resetToken === "string" && resetToken) {
          const localResetUrl = new URL("/reset-password", window.location.origin);
          localResetUrl.searchParams.set("token", resetToken);
          setDevResetUrl(localResetUrl.toString());
        } else if (typeof response.data.data?.resetUrl === "string") {
          setDevResetUrl(response.data.data.resetUrl);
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

  return (
    <AuthPageShell backHref="/" backLabel="Back to store">
      <div className="w-full max-w-md bg-surface-container-lowest border border-outline-variant/40 rounded-xl shadow-sm overflow-hidden">
        <div className="p-4 sm:p-6 space-y-5 sm:space-y-6">
          <div className="text-center space-y-2">
            <p className="text-xs uppercase tracking-[0.16em] text-primary font-bold">VIRASAT CLUB // SECURITY</p>
            <h1 className="text-2xl sm:text-3xl font-black font-headline-lg uppercase tracking-[-0.02em] text-on-surface">
              RESET PASSWORD
            </h1>
            <p className="text-xs text-on-surface-variant">
              {resetMode === "email"
                ? "Enter your account email to receive password recovery instructions"
                : "Reset your password with a WhatsApp OTP"}
            </p>
          </div>

          {!successMessage && (
            <div
              role="tablist"
              aria-label="Password recovery method"
              className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-surface-container border border-outline-variant/40"
            >
              <button
                type="button"
                role="tab"
                aria-selected={resetMode === "email"}
                onClick={() => switchResetMode("email")}
                className={`h-10 touch-manipulation rounded-md text-xs font-semibold tracking-wide transition-[color,background-color,box-shadow,transform] duration-150 active:scale-[0.98] ${
                  resetMode === "email"
                    ? "bg-primary text-on-primary shadow-sm"
                    : "text-on-surface-variant hover:text-on-surface"
                }`}
              >
                Email Link
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={resetMode === "phone"}
                onClick={() => switchResetMode("phone")}
                className={`h-10 touch-manipulation rounded-md text-xs font-semibold tracking-wide transition-[color,background-color,box-shadow,transform] duration-150 active:scale-[0.98] ${
                  resetMode === "phone"
                    ? "bg-primary text-on-primary shadow-sm"
                    : "text-on-surface-variant hover:text-on-surface"
                }`}
              >
                WhatsApp OTP
              </button>
            </div>
          )}

          {successMessage ? (
            <div className="space-y-6 text-center">
              <div className="p-4 bg-green-50 text-green-700 border border-green-200 rounded-md text-sm">
                {successMessage}
              </div>
              {devResetUrl && (
                <div className="p-4 bg-primary/10 border border-primary/20 rounded-lg text-left space-y-2">
                  <div className="text-xs font-mono font-bold text-primary uppercase flex items-center gap-1.5">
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
          ) : resetMode === "email" ? (
            <form key="email-reset-form" onSubmit={handleSubmit(onSubmit)} className="space-y-5">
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
                  className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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

              <Button type="submit" className="w-full h-11 active:scale-[0.98] transition-[transform,background-color] duration-150" disabled={isLoading}>
                {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                Send Reset Link
              </Button>
            </form>
          ) : (
            <form key="phone-reset-form" onSubmit={handlePhoneResetSubmit(onPhoneResetSubmit)} className="space-y-4">
              {apiError && (
                <div className="p-3 text-sm bg-red-50 text-red-500 border border-red-200 rounded-md">
                  {apiError}
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-sm font-medium" htmlFor="forgot-phone">
                    Mobile Number
                  </label>
                  {phoneOtpSent && (
                    <button
                      type="button"
                      onClick={() => {
                        setPhoneOtpSent(false);
                        setApiError("");
                        setCaptchaToken("");
                        setCaptchaResetKey((k) => k + 1);
                      }}
                      className="text-xs text-primary underline-offset-4 hover:underline"
                    >
                      Change number
                    </button>
                  )}
                </div>
                <input
                  id="forgot-phone"
                  type="tel"
                  autoComplete="tel"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  disabled={phoneOtpSent}
                  placeholder="9876543210 or +91 98765 43210"
                  className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
                />
              </div>

              {phoneOtpSent && (
                <>
                  <div className="p-3 bg-green-50/80 border border-green-200 rounded-md text-xs text-green-800 flex items-center gap-2">
                    <MessageCircle className="h-4 w-4 shrink-0 text-green-700" />
                    <span>WhatsApp par OTP bheja gaya hai, WhatsApp check karo</span>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-sm font-medium" htmlFor="reset-otp">
                      6-Digit OTP
                    </label>
                    <input
                      id="reset-otp"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      placeholder="123456"
                      className="flex h-12 w-full rounded-md border border-input bg-background px-3 py-2 text-center text-lg font-mono tracking-[0.3em] sm:tracking-[0.45em] font-bold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      {...registerPhoneReset("otp")}
                    />
                    {phoneResetErrors.otp && (
                      <p className="text-xs text-red-500">{phoneResetErrors.otp.message}</p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-sm font-medium" htmlFor="phone-new-password">
                      New Password
                    </label>
                    <div className="relative">
                      <input
                        id="phone-new-password"
                        type={showNewPassword ? "text" : "password"}
                        placeholder="••••••••"
                        className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pr-10"
                        {...registerPhoneReset("newPassword")}
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPassword(!showNewPassword)}
                        aria-label={showNewPassword ? "Hide password" : "Show password"}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    <p className="text-xs text-on-surface-variant leading-relaxed">
                      Must be at least 8 characters with 1 lowercase letter and 1 number.
                    </p>
                    {phoneResetErrors.newPassword && (
                      <p className="text-xs text-red-500">{phoneResetErrors.newPassword.message}</p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-sm font-medium" htmlFor="phone-confirm-password">
                      Confirm New Password
                    </label>
                    <input
                      id="phone-confirm-password"
                      type={showNewPassword ? "text" : "password"}
                      placeholder="••••••••"
                      className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      {...registerPhoneReset("confirmPassword")}
                    />
                    {phoneResetErrors.confirmPassword && (
                      <p className="text-xs text-red-500">{phoneResetErrors.confirmPassword.message}</p>
                    )}
                  </div>
                </>
              )}

              <TurnstileWidget
                action={phoneOtpSent ? "phone_reset_password" : "phone_send_otp"}
                resetKey={captchaResetKey}
                onToken={setCaptchaToken}
                onExpire={() => setCaptchaToken("")}
                onError={(message) => setApiError(message)}
              />

              {!phoneOtpSent ? (
                <Button
                  type="button"
                  onClick={handleSendPhoneResetOtp}
                  className="w-full h-11 active:scale-[0.98] transition-[transform,background-color] duration-150"
                  disabled={isLoading}
                >
                  {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <MessageCircle className="h-4 w-4 mr-2" />}
                  Send OTP
                </Button>
              ) : (
                <>
                  <Button
                    type="submit"
                    className="w-full h-11 active:scale-[0.98] transition-[transform,background-color] duration-150"
                    disabled={isLoading}
                  >
                    {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                    Reset Password
                  </Button>
                  <div className="flex items-center justify-between text-xs pt-1">
                    <span className="text-muted-foreground">Didn&apos;t receive it?</span>
                    <button
                      type="button"
                      onClick={handleSendPhoneResetOtp}
                      disabled={phoneResendCooldown > 0 || isLoading}
                      className="font-medium text-primary hover:underline disabled:text-muted-foreground disabled:no-underline flex items-center gap-1 tabular-nums"
                    >
                      <RotateCw className="h-3 w-3" />
                      {phoneResendCooldown > 0 ? `Resend in ${phoneResendCooldown}s` : "Resend OTP"}
                    </button>
                  </div>
                </>
              )}
            </form>
          )}

          <div className="mt-8 text-center text-sm text-muted-foreground">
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
