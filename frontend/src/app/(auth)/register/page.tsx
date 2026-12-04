"use client";

import { useState, useEffect, useRef, Suspense } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, Loader2, MessageCircle, RotateCw, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GoogleAuthButton } from "@/components/auth/GoogleAuthButton";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { AuthPageShell } from "@/components/auth/AuthPageShell";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";
import { sanitizeLoginRedirect } from "@/lib/authRedirect";
import { loadFormDraft, saveFormDraft, clearFormDraft } from "@/lib/formDraft";
import { normalizeIndianPhone, extractApiError } from "@/lib/phone";

const passwordSchema = z.string().min(8, "Password must be at least 8 characters long")
  .regex(/[a-z]/, "Password must contain at least one lowercase letter")
  .regex(/[0-9]/, "Password must contain at least one number");

const registerSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
  email: z.string().email("Invalid email address"),
  phone: z
    .string()
    .optional()
    .refine((val) => !val || Boolean(normalizeIndianPhone(val)), {
      message: "Please enter a valid 10-digit Indian mobile number",
    }),
  password: passwordSchema,
  confirmPassword: z.string(),
  acceptTerms: z.boolean().refine((val) => val === true, {
    message: "You must accept the Terms & Conditions and Privacy Policy to continue",
  }),
}).refine((data) => data.password === data.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"]
});

type RegisterFormValues = z.infer<typeof registerSchema>;

function RegisterForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawRedirect = searchParams.get("redirect");
  const redirectTarget = sanitizeLoginRedirect(rawRedirect);
  const { setUser, isAuthenticated, isLoading: authLoading } = useAuthStore();
  const [showPassword, setShowPassword] = useState(false);
  const [apiError, setApiError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const captchaRequired = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);

  // Post-registration phone OTP verification state (only when a phone was entered)
  const [phoneVerifyStep, setPhoneVerifyStep] = useState<{ email: string; phone: string } | null>(null);
  const [phoneOtpSent, setPhoneOtpSent] = useState(false);
  const [phoneOtp, setPhoneOtp] = useState("");
  const [phoneResendCooldown, setPhoneResendCooldown] = useState(0);
  const [phoneVerifySuccess, setPhoneVerifySuccess] = useState(false);

  useEffect(() => {
    if (phoneResendCooldown <= 0) return;
    const timer = setInterval(() => {
      setPhoneResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [phoneResendCooldown]);

  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      router.replace(rawRedirect ? redirectTarget : "/account");
    }
  }, [authLoading, isAuthenticated, rawRedirect, redirectTarget, router]);

  const loginHref = rawRedirect
    ? `/login?redirect=${encodeURIComponent(redirectTarget)}`
    : "/login";

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<RegisterFormValues>({
    resolver: zodResolver(registerSchema),
  });

  const hasRestoredDraftRef = useRef(false);

  useEffect(() => {
    const draft = loadFormDraft<{
      name?: string;
      email?: string;
      phone?: string;
      acceptTerms?: boolean;
    }>("auth_register");
    if (draft) {
      if (draft.name) setValue("name", draft.name);
      if (draft.email) setValue("email", draft.email);
      if (draft.phone) setValue("phone", draft.phone);
      if (typeof draft.acceptTerms === "boolean") {
        setValue("acceptTerms", draft.acceptTerms);
      }
    }
    hasRestoredDraftRef.current = true;
  }, [setValue]);

  useEffect(() => {
    const subscription = watch((values) => {
      if (!hasRestoredDraftRef.current) return;
      saveFormDraft("auth_register", {
        name: values.name || "",
        email: values.email || "",
        phone: values.phone || "",
        acceptTerms: Boolean(values.acceptTerms),
      });
    });
    return () => subscription.unsubscribe();
  }, [watch]);

  const onSubmit = async (data: RegisterFormValues) => {
    if (captchaRequired && !captchaToken) {
      setApiError("CAPTCHA verification is still loading. Please wait a moment and try again.");
      return;
    }

    try {
      setIsLoading(true);
      setApiError("");

      const normalizedPhone = data.phone ? normalizeIndianPhone(data.phone) || undefined : undefined;
      const payload = {
        name: data.name,
        email: data.email,
        phone: normalizedPhone,
        password: data.password,
        captchaToken: captchaToken || undefined,
      };

      const response = await api.post("/auth/register", payload);

      if (response.data.success) {
        clearFormDraft("auth_register");
        if (response.data.data?.user) {
          setUser(response.data.data.user);
        }
        if (normalizedPhone) {
          setCaptchaToken("");
          setCaptchaResetKey((key) => key + 1);
          setPhoneVerifyStep({ email: data.email, phone: normalizedPhone });
        } else {
          router.push(`/verify-email?email=${encodeURIComponent(data.email)}`);
        }
      }
    } catch (error: unknown) {
      // Turnstile tokens are single-use; request a fresh one after any failure.
      setCaptchaToken("");
      setCaptchaResetKey((key) => key + 1);
      setApiError(extractApiError(error));
    } finally {
      setIsLoading(false);
    }
  };

  const handleSendPhoneOtp = async () => {
    if (!phoneVerifyStep || phoneResendCooldown > 0) return;
    if (captchaRequired && !captchaToken) {
      setApiError("Please complete the CAPTCHA verification and try again.");
      return;
    }

    try {
      setIsLoading(true);
      setApiError("");
      await api.post("/auth/phone/send-otp", {
        phone: phoneVerifyStep.phone,
        captchaToken: captchaToken || undefined,
      });
      setPhoneOtpSent(true);
      setPhoneResendCooldown(60);
      setCaptchaToken("");
      setCaptchaResetKey((key) => key + 1);
    } catch (error: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((key) => key + 1);
      setApiError(extractApiError(error, "Failed to send WhatsApp OTP. Please try again."));
    } finally {
      setIsLoading(false);
    }
  };

  const handleVerifyPhoneOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phoneVerifyStep) return;
    if (!/^\d{6}$/.test(phoneOtp.trim())) {
      setApiError("Please enter the 6-digit OTP sent to your WhatsApp.");
      return;
    }
    if (captchaRequired && !captchaToken) {
      setApiError("Please complete the CAPTCHA verification and try again.");
      return;
    }

    try {
      setIsLoading(true);
      setApiError("");
      const res = await api.post("/auth/phone/verify-otp", {
        phone: phoneVerifyStep.phone,
        otp: phoneOtp.trim(),
        captchaToken: captchaToken || undefined,
      });
      if (res.data.success) {
        setPhoneVerifySuccess(true);
        setTimeout(() => {
          router.push(`/verify-email?email=${encodeURIComponent(phoneVerifyStep.email)}`);
        }, 1200);
      }
    } catch (error: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((key) => key + 1);
      setApiError(extractApiError(error, "Invalid or expired OTP. Please try again."));
    } finally {
      setIsLoading(false);
    }
  };

  if (authLoading || isAuthenticated) {
    return (
      <AuthPageShell backHref="/" backLabel="Back to store">
        <div className="w-full max-w-md bg-surface-container-lowest border border-outline-variant/40 rounded-xl shadow-sm p-8 flex flex-col items-center gap-3 text-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
          <p className="text-sm text-on-surface-variant">
            {isAuthenticated ? "You are already signed in. Redirecting…" : "Checking your session…"}
          </p>
        </div>
      </AuthPageShell>
    );
  }

  if (phoneVerifyStep) {
    return (
      <AuthPageShell backHref="/" backLabel="Back to store">
        <div className="w-full max-w-md bg-surface-container-lowest border border-outline-variant/40 rounded-xl shadow-sm overflow-hidden">
          <div className="p-5 sm:p-6 space-y-5">
            <div className="text-center space-y-2">
              <p className="font-mono text-xs uppercase tracking-[0.2em] text-primary font-bold">
                VIRASAT CLUB // WHATSAPP OTP
              </p>
              <h1 className="text-2xl sm:text-3xl font-black font-headline-lg uppercase tracking-tight text-on-surface">
                VERIFY PHONE
              </h1>
              <p className="text-xs font-mono text-on-surface-variant">
                VERIFY +91 {phoneVerifyStep.phone} TO ENABLE PHONE LOGIN
              </p>
            </div>

            {apiError && (
              <div className="p-3 text-sm bg-red-50 text-red-500 border border-red-200 rounded-md">
                {apiError}
              </div>
            )}

            {phoneVerifySuccess ? (
              <div className="p-4 bg-green-50 text-green-700 border border-green-200 rounded-md text-sm flex items-center justify-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-green-600 shrink-0" />
                <span>Phone verified! Continuing to email verification...</span>
              </div>
            ) : !phoneOtpSent ? (
              <div className="space-y-4">
                <TurnstileWidget
                  action="phone_send_otp"
                  resetKey={captchaResetKey}
                  onToken={setCaptchaToken}
                  onExpire={() => setCaptchaToken("")}
                  onError={(message) => setApiError(message)}
                />
                <Button
                  type="button"
                  onClick={handleSendPhoneOtp}
                  className="w-full h-11 font-mono uppercase tracking-wider font-bold text-xs active:scale-[0.98] transition-[transform,background-color] duration-150"
                  disabled={isLoading}
                >
                  {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <MessageCircle className="h-4 w-4 mr-2" />}
                  Send WhatsApp OTP
                </Button>
                <button
                  type="button"
                  onClick={() => router.push(`/verify-email?email=${encodeURIComponent(phoneVerifyStep.email)}`)}
                  className="w-full text-center text-xs text-muted-foreground hover:text-foreground underline-offset-4 hover:underline py-1"
                >
                  Skip for now &amp; verify email
                </button>
              </div>
            ) : (
              <form onSubmit={handleVerifyPhoneOtp} className="space-y-4">
                <div className="p-3 bg-green-50/80 border border-green-200 rounded-md text-xs text-green-800 flex items-center gap-2">
                  <MessageCircle className="h-4 w-4 shrink-0 text-green-700" />
                  <span>WhatsApp par OTP bheja gaya hai, WhatsApp check karo</span>
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium" htmlFor="register-phone-otp">
                    6-Digit OTP
                  </label>
                  <input
                    id="register-phone-otp"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={phoneOtp}
                    onChange={(e) => setPhoneOtp(e.target.value.replace(/\D/g, ""))}
                    placeholder="123456"
                    className="flex h-12 w-full rounded-md border border-input bg-background px-3 py-2 text-center text-xl font-mono tracking-[0.45em] font-bold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    autoFocus
                  />
                </div>

                <TurnstileWidget
                  action="phone_verify_otp"
                  resetKey={captchaResetKey}
                  onToken={setCaptchaToken}
                  onExpire={() => setCaptchaToken("")}
                  onError={(message) => setApiError(message)}
                />

                <Button
                  type="submit"
                  className="w-full h-11 font-mono uppercase tracking-wider font-bold text-xs active:scale-[0.98] transition-[transform,background-color] duration-150"
                  disabled={isLoading || phoneOtp.length < 6}
                >
                  {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                  Verify Phone &amp; Continue
                </Button>

                <div className="flex items-center justify-between text-xs pt-1">
                  <button
                    type="button"
                    onClick={handleSendPhoneOtp}
                    disabled={phoneResendCooldown > 0 || isLoading}
                    className="font-medium text-primary hover:underline disabled:text-muted-foreground disabled:no-underline flex items-center gap-1 tabular-nums"
                  >
                    <RotateCw className="h-3 w-3" />
                    {phoneResendCooldown > 0 ? `Resend in ${phoneResendCooldown}s` : "Resend OTP"}
                  </button>
                  <button
                    type="button"
                    onClick={() => router.push(`/verify-email?email=${encodeURIComponent(phoneVerifyStep.email)}`)}
                    className="text-muted-foreground hover:text-foreground underline-offset-4 hover:underline"
                  >
                    Skip to email verification
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </AuthPageShell>
    );
  }

  return (
    <AuthPageShell backHref="/" backLabel="Back to store">
      <div className="w-full max-w-md bg-surface-container-lowest border border-outline-variant/40 rounded-xl shadow-sm overflow-hidden">
        <div className="p-5 sm:p-6 space-y-4 sm:space-y-5">
          <div className="text-center space-y-2">
            <p className="font-mono text-xs uppercase tracking-[0.2em] text-primary font-bold">VIRASAT CLUB</p>
            <h1 className="text-2xl sm:text-3xl font-black font-headline-lg uppercase tracking-tight text-on-surface">
              CREATE ACCOUNT
            </h1>
            <p className="text-xs font-mono text-on-surface-variant">
              JOIN VIRASAT CLUB FOR FAST CHECKOUT &amp; MEMBER OFFERS
            </p>
          </div>

          <GoogleAuthButton
            label="Sign up with Google"
            redirectTo={redirectTarget}
            captchaToken={captchaToken}
            onError={(err) => setApiError(err)}
          />

          <div className="relative my-3 sm:my-4">
            <div className="absolute inset-0 flex items-center">
              <span className="w-full border-t border-outline-variant/40" />
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-surface-container-lowest px-2 text-muted-foreground font-mono">
                or continue with email
              </span>
            </div>
          </div>

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            {apiError && (
              <div className="p-3 text-sm bg-red-50 text-red-500 border border-red-200 rounded-md">
                {apiError}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="name">
                Full Name
              </label>
              <input
                id="name"
                type="text"
                placeholder="John Doe"
                className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                {...register("name")}
              />
              {errors.name && <p className="text-xs text-red-500">{errors.name.message}</p>}
            </div>

            <div className="space-y-1.5">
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
              {errors.email && <p className="text-xs text-red-500">{errors.email.message}</p>}
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="phone">
                Phone Number <span className="text-muted-foreground font-normal">(Optional)</span>
              </label>
              <input
                id="phone"
                type="tel"
                placeholder="+91 98765 43210"
                className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                {...register("phone")}
              />
              {errors.phone && <p className="text-xs text-red-500">{errors.phone.message}</p>}
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="password">
                Password
              </label>
              <div className="relative">
                <input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  placeholder="••••••••"
                  className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pr-10"
                  {...register("password")}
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
              <p className="text-[11px] text-on-surface-variant leading-relaxed">
                Must be at least 8 characters with 1 lowercase letter and 1 number.
              </p>
              {errors.password && <p className="text-xs text-red-500">{errors.password.message}</p>}
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="confirmPassword">
                Confirm Password
              </label>
              <input
                id="confirmPassword"
                type={showPassword ? "text" : "password"}
                placeholder="••••••••"
                className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pr-10"
                {...register("confirmPassword")}
              />
              {errors.confirmPassword && <p className="text-xs text-red-500">{errors.confirmPassword.message}</p>}
            </div>

            <div className="space-y-1.5 pt-1">
              <label className="flex items-start gap-2.5 text-xs text-on-surface-variant cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 rounded border-outline-variant text-primary focus:ring-primary"
                  {...register("acceptTerms")}
                />
                <span>
                  I agree to the{" "}
                  <Link href="/terms" className="text-primary font-medium hover:underline">
                    Terms &amp; Conditions
                  </Link>{" "}
                  and{" "}
                  <Link href="/privacy" className="text-primary font-medium hover:underline">
                    Privacy Policy
                  </Link>
                  .
                </span>
              </label>
              {errors.acceptTerms && <p className="text-xs text-red-500">{errors.acceptTerms.message}</p>}
            </div>

            <TurnstileWidget
              action="register"
              resetKey={captchaResetKey}
              onToken={setCaptchaToken}
              onExpire={() => setCaptchaToken("")}
              onError={(message) => setApiError(message)}
            />

            <Button type="submit" className="w-full h-11 font-mono uppercase tracking-wider font-bold text-xs mt-1" disabled={isLoading}>
              {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Create Account
            </Button>
          </form>

          <div className="mt-4 text-center text-sm text-muted-foreground">
            Already have an account?{" "}
            <Link
              href={loginHref}
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              Sign In
            </Link>
          </div>
        </div>
      </div>
    </AuthPageShell>
  );
}

export default function RegisterPage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center">Loading...</div>}>
      <RegisterForm />
    </Suspense>
  );
}
