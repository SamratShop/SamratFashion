"use client";

import { useState, useEffect, useRef, Suspense } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, Loader2, MessageCircle, Lock, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { GoogleAuthButton } from "@/components/auth/GoogleAuthButton";
import { AuthPageShell } from "@/components/auth/AuthPageShell";
import { api } from "@/lib/api";
import { resolveAdminLandingRoute } from "@/lib/adminPermissions";
import { useAuthStore } from "@/store/useAuthStore";
import { useCartStore } from "@/store/useCartStore";
import { useWishlistStore } from "@/store/useWishlistStore";
import { sanitizeLoginRedirect } from "@/lib/authRedirect";
import { loadFormDraft, saveFormDraft, clearFormDraft } from "@/lib/formDraft";
import { normalizeIndianPhone, extractApiError } from "@/lib/phone";
import { useAuthFeatures } from "@/lib/useAuthFeatures";

const loginSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(1, "Email or mobile number is required")
    .refine(
      (val) =>
        z.string().email().safeParse(val).success || Boolean(normalizeIndianPhone(val)),
      { message: "Enter a valid email address or 10-digit mobile number" }
    ),
  password: z.string().min(8, "Password must be at least 8 characters"),
});

type LoginFormValues = z.infer<typeof loginSchema>;

function getSignInContextMessage(reason: string | null, redirect: string | null): string {
  if (reason === "wishlist" || redirect?.startsWith("/account/wishlist")) {
    return "Sign in is required to save items and view your wishlist.";
  }
  if (reason === "cart" || redirect?.startsWith("/cart") || reason === "checkout" || redirect?.startsWith("/checkout")) {
    return "Sign in is required to shop — add items to your bag and check out.";
  }
  if (reason === "orders" || redirect?.startsWith("/account/orders")) {
    return "Sign in to view your order history, shipments, and invoices.";
  }
  if (reason === "product" || redirect?.startsWith("/shop/")) {
    return "Sign in is required to shop — you'll return right to this product after signing in.";
  }
  return "Sign in is required to shop, save wishlists, and view your orders.";
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawRedirect = searchParams.get("redirect");
  const reason = searchParams.get("reason");
  const isExpired = searchParams.get("expired") === "true";
  const redirectTarget = sanitizeLoginRedirect(rawRedirect);
  const { setUser, user, isAuthenticated, isLoading: authLoading } = useAuthStore();
  const { whatsappOtpEnabled } = useAuthFeatures();
  const [authMode, setAuthMode] = useState<"password" | "otp">(() =>
    whatsappOtpEnabled ? "otp" : "password"
  );
  const [userPickedMode, setUserPickedMode] = useState(false);
  const [otpPhone, setOtpPhone] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [showPassword, setShowPassword] = useState(false);
  const [apiError, setApiError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const captchaRequired = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);
  const [isRedirecting, setIsRedirecting] = useState(false);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (whatsappOtpEnabled && !userPickedMode) {
      setAuthMode("otp");
    } else if (!whatsappOtpEnabled && authMode === "otp") {
      setAuthMode("password");
    }
  }, [whatsappOtpEnabled, authMode, userPickedMode]);

  useEffect(() => {
    if (isRedirecting) return;
    if (!authLoading && isAuthenticated) {
      if (!rawRedirect && (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN")) {
        let cancelled = false;
        resolveAdminLandingRoute().then((destination) => {
          if (!cancelled) {
            router.replace(destination);
          }
        });
        return () => {
          cancelled = true;
        };
      } else {
        router.replace(rawRedirect ? redirectTarget : "/account");
      }
    }
  }, [authLoading, isAuthenticated, user, rawRedirect, redirectTarget, isRedirecting, router]);

  const contextMessage = getSignInContextMessage(reason, rawRedirect);
  const showContextMessage = Boolean(
    isExpired ||
    reason ||
    (rawRedirect && rawRedirect !== "/account" && rawRedirect !== "/")
  );
  const registerHref = rawRedirect
    ? `/register?redirect=${encodeURIComponent(redirectTarget)}`
    : "/register";

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
  });

  const hasRestoredDraftRef = useRef(false);

  useEffect(() => {
    const draft = loadFormDraft<{ identifier?: string; email?: string }>("auth_login");
    if (draft?.identifier) {
      setValue("identifier", draft.identifier);
    } else if (draft?.email) {
      setValue("identifier", draft.email);
    }
    hasRestoredDraftRef.current = true;
  }, [setValue]);

  useEffect(() => {
    const subscription = watch((values) => {
      if (!hasRestoredDraftRef.current) return;
      saveFormDraft("auth_login", { identifier: values.identifier || "" });
    });
    return () => subscription.unsubscribe();
  }, [watch]);

  const completeLoginSession = async (loggedUser: any) => {
    clearFormDraft("auth_login");
    const isAdminUser =
      loggedUser.role === "ADMIN" || loggedUser.role === "SUPER_ADMIN";
    const needsAdminLanding = !rawRedirect && isAdminUser;

    if (needsAdminLanding) {
      setIsRedirecting(true);
    }
    const destination = needsAdminLanding
      ? await resolveAdminLandingRoute()
      : rawRedirect
        ? redirectTarget
        : "/account";
    setUser(loggedUser);
    Promise.all([
      useCartStore.getState().fetchCart().catch(() => {}),
      useWishlistStore.getState().fetchWishlist().catch(() => {}),
    ]);
    router.replace(destination);
  };

  const onSubmit = async (data: LoginFormValues) => {
    if (captchaRequired && !captchaToken) {
      setApiError("Please complete the CAPTCHA verification and try again.");
      return;
    }

    try {
      setIsLoading(true);
      setApiError("");

      const response = await api.post("/auth/login", {
        identifier: data.identifier.trim(),
        password: data.password,
        captchaToken: captchaToken || undefined,
      });

      if (response.data.success) {
        await completeLoginSession(response.data.data.user);
      } else {
        setApiError(response.data?.message || "Invalid email/phone or password.");
      }
    } catch (error: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
      const code =
        error && typeof error === "object" && "response" in error
          ? (error.response as { data?: { code?: string } })?.data?.code
          : undefined;
      if (code === "PASSWORD_NOT_SET" && whatsappOtpEnabled) {
        const canonicalPhone = normalizeIndianPhone(data.identifier);
        if (canonicalPhone) {
          setOtpPhone(canonicalPhone);
        }
        setAuthMode("otp");
      }
      setApiError(extractApiError(error, "An unexpected error occurred. Please try again."));
    } finally {
      setIsLoading(false);
    }
  };

  const handleSendOtp = async () => {
    const canonicalPhone = normalizeIndianPhone(otpPhone);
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
        purpose: "login",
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

  const handleVerifyOtpLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const canonicalPhone = normalizeIndianPhone(otpPhone);
    if (!canonicalPhone) {
      setApiError("Please enter a valid 10-digit Indian mobile number.");
      return;
    }
    if (!/^\d{6}$/.test(otpCode.trim())) {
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
      const response = await api.post("/auth/login-otp", {
        phone: canonicalPhone,
        otp: otpCode.trim(),
        captchaToken: captchaToken || undefined,
      });
      if (response.data?.success) {
        await completeLoginSession(response.data.data.user);
      } else {
        setApiError(response.data?.message || "Invalid or expired OTP.");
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
            <p className="font-sans text-xs uppercase tracking-[0.12em] text-[#004AC6] font-bold">
              VIRASAT CLUB
            </p>
            <h1 className="text-2xl sm:text-3xl font-bold font-headline-lg uppercase tracking-tight text-on-surface">
              SIGN IN
            </h1>
            <p className="text-xs font-sans text-on-surface-variant">
              ACCESS YOUR BAG, WISHLIST &amp; ORDERS
            </p>
          </div>

          <GoogleAuthButton
            label="Continue with Google"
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
                {whatsappOtpEnabled ? "or sign in with" : "or continue with email"}
              </span>
            </div>
          </div>

          {whatsappOtpEnabled && (
            <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100/90 p-1 border border-slate-200/80">
              <button
                type="button"
                onClick={() => {
                  setUserPickedMode(true);
                  setAuthMode("otp");
                  setApiError("");
                }}
                className={`inline-flex items-center justify-center gap-1.5 h-9 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  authMode === "otp"
                    ? "bg-emerald-600 text-white shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <MessageCircle className="h-3.5 w-3.5" />
                WhatsApp OTP
              </button>
              <button
                type="button"
                onClick={() => {
                  setUserPickedMode(true);
                  setAuthMode("password");
                  setApiError("");
                }}
                className={`inline-flex items-center justify-center gap-1.5 h-9 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  authMode === "password"
                    ? "bg-[#004AC6] text-white shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Lock className="h-3.5 w-3.5" />
                Password
              </button>
            </div>
          )}

          {showContextMessage && (
            <p className="text-center text-xs text-on-surface-variant">
              {isExpired
                ? "Your session expired. Sign in again to continue shopping."
                : contextMessage}
            </p>
          )}

          {authMode === "otp" && whatsappOtpEnabled ? (
            <form onSubmit={handleVerifyOtpLogin} className="space-y-4">
              {apiError && (
                <div role="alert" className="p-3 text-sm bg-red-50 text-red-500 border border-red-200 rounded-md">
                  {apiError}
                </div>
              )}

              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="otp-phone">
                  Mobile Number
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-on-surface-variant font-medium">
                    +91
                  </span>
                  <input
                    id="otp-phone"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel-national"
                    placeholder="9876543210"
                    value={otpPhone}
                    disabled={otpSent}
                    onChange={(e) => setOtpPhone(e.target.value)}
                    className="flex h-11 w-full rounded-md border border-input bg-background pl-12 pr-3.5 py-2 text-base sm:text-sm ring-offset-background placeholder:text-on-surface-variant focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                  />
                </div>
              </div>

              {otpSent && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-sm font-medium" htmlFor="otp-code">
                      6-Digit WhatsApp OTP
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
                    id="otp-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    autoComplete="one-time-code"
                    placeholder="123456"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm tracking-[0.25em] font-mono tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-900 leading-relaxed">
                    <p>
                      If this mobile number is registered &amp; verified, a 6-digit OTP has been sent to your WhatsApp.
                    </p>
                    <p className="mt-1">
                      Didn&apos;t get an OTP? Make sure your number is on WhatsApp and registered —{" "}
                      <Link href="/register" className="font-semibold text-[#004AC6] underline">
                        Create a new account
                      </Link>
                      .
                    </p>
                  </div>
                </div>
              )}

              <TurnstileWidget
                action={otpSent ? "login_otp" : "phone_send_otp"}
                resetKey={captchaResetKey}
                onToken={setCaptchaToken}
                onExpire={() => setCaptchaToken("")}
                onError={(message) => setApiError(message)}
              />

              {!otpSent ? (
                <Button
                  type="button"
                  variant="cobalt"
                  onClick={handleSendOtp}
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
                  Verify &amp; Sign In
                </Button>
              )}
            </form>
          ) : (
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
              {apiError && (
                <div role="alert" className="p-3 text-sm bg-red-50 text-red-500 border border-red-200 rounded-md">
                  {apiError}
                </div>
              )}

              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="customer-email">
                  {whatsappOtpEnabled ? "Email or Mobile Number" : "Email Address"}
                </label>
                <input
                  id="customer-email"
                  type={whatsappOtpEnabled ? "text" : "email"}
                  autoComplete={whatsappOtpEnabled ? "username" : "email"}
                  placeholder={whatsappOtpEnabled ? "name@example.com or 9876543210" : "name@example.com"}
                  className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-on-surface-variant focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                  {...register("identifier")}
                />
                {errors.identifier && (
                  <p className="text-xs text-red-500">{errors.identifier.message}</p>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-sm font-medium" htmlFor="customer-password">
                    Password
                  </label>
                  <Link
                    href="/forgot-password"
                    className="inline-flex min-h-[28px] items-center text-xs text-primary underline-offset-4 hover:underline"
                  >
                    Forgot password?
                  </Link>
                </div>
                <div className="relative">
                  <input
                    id="customer-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    placeholder="••••••••"
                    className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm ring-offset-background placeholder:text-on-surface-variant focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pr-12"
                    {...register("password")}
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
                {errors.password && (
                  <p className="text-xs text-red-500">{errors.password.message}</p>
                )}
              </div>

              <TurnstileWidget
                action="login"
                resetKey={captchaResetKey}
                onToken={setCaptchaToken}
                onExpire={() => setCaptchaToken("")}
                onError={(message) => setApiError(message)}
              />

              <Button type="submit" variant="cobalt" className="w-full h-11 font-sans uppercase tracking-wider font-bold text-xs active:scale-[0.97] transition-transform duration-150" disabled={isLoading}>
                {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                Sign In
              </Button>
            </form>
          )}

          <div className="mt-4 text-center text-sm text-on-surface-variant">
            Don&apos;t have an account?{" "}
            <Link
              href={registerHref}
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              Create an account
            </Link>
          </div>
        </div>
      </div>
    </AuthPageShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center">Loading...</div>}>
      <LoginForm />
    </Suspense>
  );
}
