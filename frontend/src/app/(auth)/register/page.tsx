"use client";

import { useState, useEffect, useRef, Suspense } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, Loader2, Mail, MessageCircle, RotateCw, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GoogleAuthButton } from "@/components/auth/GoogleAuthButton";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { AuthPageShell } from "@/components/auth/AuthPageShell";
import { api } from "@/lib/api";
import { useAuthStore, isUserVerified } from "@/store/useAuthStore";
import { sanitizeLoginRedirect } from "@/lib/authRedirect";
import { loadFormDraft, saveFormDraft, clearFormDraft } from "@/lib/formDraft";
import { normalizeIndianPhone, extractApiError } from "@/lib/phone";
import { useAuthFeatures } from "@/lib/useAuthFeatures";

const passwordSchema = z.string().min(8, "Password must be at least 8 characters long")
  .regex(/[a-z]/, "Password must contain at least one lowercase letter")
  .regex(/[0-9]/, "Password must contain at least one number");

const registerSchema = z.object({
  signupChannel: z.enum(["email", "phone"]).default("email"),
  name: z.string().min(2, "Name must be at least 2 characters"),
  email: z.string().optional(),
  phone: z.string().optional(),
  password: z.string().optional(),
  confirmPassword: z.string().optional(),
  acceptTerms: z.boolean().refine((val) => val === true, {
    message: "You must accept the Terms & Conditions and Privacy Policy to continue",
  }),
}).superRefine((data, ctx) => {
  const emailVal = (data.email || "").trim();
  const phoneVal = (data.phone || "").trim();
  const passwordVal = data.password || "";
  const confirmVal = data.confirmPassword || "";

  if (data.signupChannel === "email") {
    if (!emailVal || !z.string().email().safeParse(emailVal).success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid email address",
        path: ["email"],
      });
    }
    if (phoneVal && !normalizeIndianPhone(phoneVal)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Please enter a valid 10-digit Indian mobile number",
        path: ["phone"],
      });
    }
    const pwRes = passwordSchema.safeParse(passwordVal);
    if (!pwRes.success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: pwRes.error.issues[0]?.message || "Invalid password",
        path: ["password"],
      });
    }
    if (passwordVal !== confirmVal) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Passwords do not match",
        path: ["confirmPassword"],
      });
    }
  } else {
    if (!phoneVal || !normalizeIndianPhone(phoneVal)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Please enter a valid 10-digit Indian mobile number",
        path: ["phone"],
      });
    }
    if (passwordVal.length > 0) {
      const pwRes = passwordSchema.safeParse(passwordVal);
      if (!pwRes.success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: pwRes.error.issues[0]?.message || "Invalid password",
          path: ["password"],
        });
      }
      if (passwordVal !== confirmVal) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Passwords do not match",
          path: ["confirmPassword"],
        });
      }
    }
  }
});

type RegisterFormValues = z.input<typeof registerSchema>;

function RegisterForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawRedirect = searchParams.get("redirect");
  const redirectTarget = sanitizeLoginRedirect(rawRedirect);
  const { setUser, isAuthenticated, isLoading: authLoading } = useAuthStore();
  const { whatsappOtpEnabled } = useAuthFeatures();
  const [signupChannel, setSignupChannel] = useState<"email" | "phone">(() =>
    whatsappOtpEnabled ? "phone" : "email"
  );
  const [userPickedChannel, setUserPickedChannel] = useState(false);
  const [showOptionalPassword, setShowOptionalPassword] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [apiError, setApiError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const captchaRequired = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);
  const [pendingVerifyPhone, setPendingVerifyPhone] = useState("");
  const [pendingChallengeId, setPendingChallengeId] = useState("");
  const [phoneOtpSent, setPhoneOtpSent] = useState(false);
  const [phoneOtpCode, setPhoneOtpCode] = useState("");
  const [resendCooldown, setResendCooldown] = useState(0);
  const [phoneVerifiedDone, setPhoneVerifiedDone] = useState(false);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (!whatsappOtpEnabled && signupChannel === "phone") {
      setSignupChannel("email");
    }
  }, [whatsappOtpEnabled, signupChannel]);

  useEffect(() => {
    if (whatsappOtpEnabled && !userPickedChannel) {
      setSignupChannel("phone");
    }
  }, [whatsappOtpEnabled, userPickedChannel]);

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
    defaultValues: {
      signupChannel: "email",
    },
  });

  useEffect(() => {
    setValue("signupChannel", signupChannel);
  }, [signupChannel, setValue]);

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

      const canonicalPhone = data.phone ? normalizeIndianPhone(data.phone) || undefined : undefined;
      const payload =
        signupChannel === "phone" && whatsappOtpEnabled
          ? {
              name: data.name,
              phone: canonicalPhone,
              password: data.password?.trim() ? data.password : undefined,
              captchaToken: captchaToken || undefined,
            }
          : {
              name: data.name,
              email: (data.email || "").trim(),
              phone: canonicalPhone,
              password: data.password,
              captchaToken: captchaToken || undefined,
            };

      const response = await api.post("/auth/register", payload);

      if (response.data.success) {
        clearFormDraft("auth_register");
        setCaptchaToken("");
        setCaptchaResetKey((key) => key + 1);
        if (response.data.data?.user && !response.data.data?.requiresVerification && !response.data.data?.requiresPhoneVerification && isUserVerified(response.data.data.user)) {
          setUser(response.data.data.user);
        }
        if (signupChannel === "phone" && canonicalPhone && response.data.data?.requiresPhoneVerification) {
          const challengeId = response.data.data?.challengeId || "";
          setPendingVerifyPhone(canonicalPhone);
          setPendingChallengeId(challengeId);
          if (!captchaRequired && challengeId) {
            try {
              await api.post("/auth/phone/send-otp", {
                phone: canonicalPhone,
                purpose: "register",
                challengeId,
              });
              setPhoneOtpSent(true);
              setResendCooldown(60);
            } catch {
              // User can click Send OTP in the verification step
            }
          }
          return;
        }
        router.push(`/verify-email?email=${encodeURIComponent((data.email || "").trim())}`);
      }
    } catch (error: unknown) {
      // Turnstile tokens are single-use; request a fresh one after any failure.
      setCaptchaToken("");
      setCaptchaResetKey((key) => key + 1);
      setApiError(extractApiError(error, "An unexpected error occurred. Please try again."));
    } finally {
      setIsLoading(false);
    }
  };

  const handleSendRegisterOtp = async () => {
    if (!pendingVerifyPhone || resendCooldown > 0) return;
    if (captchaRequired && !captchaToken) {
      setApiError("Please complete the CAPTCHA verification and try again.");
      return;
    }
    try {
      setIsLoading(true);
      setApiError("");
      await api.post("/auth/phone/send-otp", {
        phone: pendingVerifyPhone,
        purpose: "register",
        challengeId: pendingChallengeId,
        captchaToken: captchaToken || undefined,
      });
      setPhoneOtpSent(true);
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

  const handleVerifyRegisterOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(phoneOtpCode.trim())) {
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
        phone: pendingVerifyPhone,
        otp: phoneOtpCode.trim(),
        challengeId: pendingChallengeId,
        purpose: "register",
        captchaToken: captchaToken || undefined,
      });
      if (res.data?.success) {
        setPhoneVerifiedDone(true);
      }
    } catch (error: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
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

  return (
    <AuthPageShell backHref="/" backLabel="Back to store">
      <div className="w-full max-w-md bg-surface-container-lowest border border-primary/15 rounded-2xl shadow-md overflow-hidden">
        <div className="h-1.5 w-full bg-gradient-to-r from-[#004AC6] via-emerald-500 to-amber-500" />
        <div className="p-5 sm:p-6 space-y-4 sm:space-y-5">
          <div className="text-center space-y-2">
            <p className="font-sans text-xs uppercase tracking-[0.12em] text-[#004AC6] font-bold">VIRASAT CLUB</p>
            <h1 className="text-2xl sm:text-3xl font-bold font-headline-lg uppercase tracking-tight text-on-surface">
              CREATE ACCOUNT
            </h1>
            <p className="text-xs font-sans text-on-surface-variant">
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
              <span className="bg-surface-container-lowest px-2 text-on-surface-variant font-sans">
                {whatsappOtpEnabled ? "or register with" : "or continue with email"}
              </span>
            </div>
          </div>

          {pendingVerifyPhone ? (
            phoneVerifiedDone ? (
              <div className="space-y-4 text-center py-2">
                <div className="p-4 bg-green-50 text-green-700 border border-green-200 rounded-lg text-sm flex items-center justify-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" />
                  <span>Mobile number +91 {pendingVerifyPhone} verified successfully!</span>
                </div>
                <Link href={loginHref} className="block w-full">
                  <Button variant="cobalt" className="w-full h-11 font-sans uppercase tracking-wider font-bold text-xs">
                    Continue to Sign In
                  </Button>
                </Link>
              </div>
            ) : (
              <form onSubmit={handleVerifyRegisterOtp} className="space-y-4">
                {apiError && (
                  <div className="p-3 text-sm bg-red-50 text-red-500 border border-red-200 rounded-md">
                    {apiError}
                  </div>
                )}
                <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/30 text-xs text-on-surface-variant">
                  Verify your WhatsApp number <span className="font-semibold text-on-surface">+91 {pendingVerifyPhone}</span> to activate your account.
                </div>

                {phoneOtpSent && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-sm font-medium" htmlFor="reg-otp-code">
                        6-Digit WhatsApp OTP
                      </label>
                      <button
                        type="button"
                        disabled={isLoading || resendCooldown > 0}
                        onClick={handleSendRegisterOtp}
                        className="inline-flex items-center gap-1 text-xs text-primary hover:underline disabled:opacity-50"
                      >
                        <RotateCw className="h-3 w-3" />
                        <span className="tabular-nums">
                          {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : "Resend OTP"}
                        </span>
                      </button>
                    </div>
                    <input
                      id="reg-otp-code"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      autoComplete="one-time-code"
                      placeholder="123456"
                      value={phoneOtpCode}
                      onChange={(e) => setPhoneOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                      className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm tracking-[0.25em] font-mono tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>
                )}

                <TurnstileWidget
                  action={phoneOtpSent ? "phone_verify_otp" : "phone_send_otp"}
                  resetKey={captchaResetKey}
                  onToken={setCaptchaToken}
                  onExpire={() => setCaptchaToken("")}
                  onError={(message) => setApiError(message)}
                />

                {!phoneOtpSent ? (
                  <Button
                    type="button"
                    variant="cobalt"
                    onClick={handleSendRegisterOtp}
                    className="w-full h-11 font-sans uppercase tracking-wider font-bold text-xs active:scale-[0.97] transition-transform duration-150"
                    disabled={isLoading}
                  >
                    {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <MessageCircle className="h-4 w-4 mr-2" />}
                    Send WhatsApp OTP
                  </Button>
                ) : (
                  <Button
                    type="submit"
                    variant="cobalt"
                    className="w-full h-11 font-sans uppercase tracking-wider font-bold text-xs active:scale-[0.97] transition-transform duration-150"
                    disabled={isLoading}
                  >
                    {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                    Verify Mobile Number
                  </Button>
                )}
              </form>
            )
          ) : (
            <>
              {whatsappOtpEnabled && (
                <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100/90 p-1 border border-slate-200/80">
                  <button
                    type="button"
                    onClick={() => {
                      setUserPickedChannel(true);
                      setSignupChannel("phone");
                      setApiError("");
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 h-9 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      signupChannel === "phone"
                        ? "bg-emerald-600 text-white shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    WhatsApp Mobile
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setUserPickedChannel(true);
                      setSignupChannel("email");
                      setApiError("");
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 h-9 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      signupChannel === "email"
                        ? "bg-[#004AC6] text-white shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    <Mail className="h-3.5 w-3.5" />
                    Email
                  </button>
                </div>
              )}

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

                {signupChannel === "email" && (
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
                )}

                <div className="space-y-1.5">
                  <label className="text-sm font-medium" htmlFor="phone">
                    Phone Number {signupChannel === "email" ? <span className="text-on-surface-variant font-normal">(Optional)</span> : null}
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

                {signupChannel === "phone" && !showOptionalPassword ? (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3.5 py-2.5 text-xs text-emerald-900 flex items-center justify-between gap-2">
                    <span>
                      <strong>No password needed!</strong> Sign in anytime with WhatsApp OTP.
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowOptionalPassword(true)}
                      className="text-primary font-semibold hover:underline shrink-0 cursor-pointer"
                    >
                      + Set Password (Optional)
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-sm font-medium" htmlFor="password">
                          Password {signupChannel === "phone" ? <span className="text-on-surface-variant font-normal">(Optional)</span> : null}
                        </label>
                        {signupChannel === "phone" && (
                          <button
                            type="button"
                            onClick={() => {
                              setShowOptionalPassword(false);
                              setValue("password", "");
                              setValue("confirmPassword", "");
                            }}
                            className="text-xs text-on-surface-variant hover:text-on-surface underline cursor-pointer"
                          >
                            Skip password
                          </button>
                        )}
                      </div>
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
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-foreground"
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
                        Confirm Password {signupChannel === "phone" ? <span className="text-on-surface-variant font-normal">(Optional)</span> : null}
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
                  </>
                )}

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

                <Button type="submit" variant="cobalt" className="w-full h-11 font-sans uppercase tracking-wider font-bold text-xs mt-1 active:scale-[0.97] transition-transform duration-150" disabled={isLoading}>
                  {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                  Create Account
                </Button>
              </form>
            </>
          )}

          <div className="mt-4 text-center text-sm text-on-surface-variant">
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
