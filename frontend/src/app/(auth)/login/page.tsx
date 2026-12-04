"use client";

import { useState, useEffect, useRef, Suspense } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, Loader2, MessageCircle, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { GoogleAuthButton } from "@/components/auth/GoogleAuthButton";
import { AuthPageShell } from "@/components/auth/AuthPageShell";
import { api } from "@/lib/api";
import { resolveAdminLandingRoute } from "@/lib/adminPermissions";
import { useAuthStore, User } from "@/store/useAuthStore";
import { useCartStore } from "@/store/useCartStore";
import { useWishlistStore } from "@/store/useWishlistStore";
import { sanitizeLoginRedirect } from "@/lib/authRedirect";
import { loadFormDraft, saveFormDraft, clearFormDraft } from "@/lib/formDraft";
import { normalizeIndianPhone, extractApiError } from "@/lib/phone";

const loginSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(1, "Email or mobile number is required")
    .refine(
      (val) => z.string().email().safeParse(val).success || Boolean(normalizeIndianPhone(val)),
      "Enter a valid email address or 10-digit Indian mobile number"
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
  const [showPassword, setShowPassword] = useState(false);
  const [apiError, setApiError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const captchaRequired = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);
  const [isRedirecting, setIsRedirecting] = useState(false);

  // Login mode toggle: password vs WhatsApp OTP
  const [loginMode, setLoginMode] = useState<"password" | "otp">("password");
  const [passwordNotSetPrompt, setPasswordNotSetPrompt] = useState(false);
  const [otpPhone, setOtpPhone] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [resendCooldown, setResendCooldown] = useState(0);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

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
    const saved = draft?.identifier || draft?.email;
    if (saved) {
      setValue("identifier", saved);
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

  const completeLogin = async (loggedUser: User) => {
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
      setPasswordNotSetPrompt(false);

      const response = await api.post("/auth/login", {
        identifier: data.identifier.trim(),
        password: data.password,
        captchaToken: captchaToken || undefined,
      });

      if (response.data.success) {
        await completeLogin(response.data.data.user);
      }
    } catch (error: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
      const errCode =
        error && typeof error === "object" && "response" in error
          ? (error as { response?: { data?: { code?: string } } }).response?.data?.code
          : undefined;
      if (errCode === "PASSWORD_NOT_SET") {
        setPasswordNotSetPrompt(true);
        const maybePhone = normalizeIndianPhone(data.identifier);
        if (maybePhone) {
          setOtpPhone(maybePhone);
        }
      }
      setApiError(extractApiError(error));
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
        captchaToken: captchaToken || undefined,
      });
      setOtpSent(true);
      setResendCooldown(60);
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

  const handleLoginWithOtp = async (e: React.FormEvent) => {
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

      if (response.data.success) {
        await completeLogin(response.data.data.user);
      }
    } catch (error: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
      setApiError(extractApiError(error));
    } finally {
      setIsLoading(false);
    }
  };

  const switchLoginMode = (mode: "password" | "otp") => {
    if (mode === loginMode) return;
    setLoginMode(mode);
    setApiError("");
    setPasswordNotSetPrompt(false);
    setCaptchaToken("");
    setCaptchaResetKey((k) => k + 1);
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
      <div className="w-full max-w-md bg-surface-container-lowest border border-outline-variant/40 rounded-xl shadow-sm overflow-hidden">
        <div className="p-4 sm:p-6 space-y-4 sm:space-y-5">
          <div className="text-center space-y-2">
            <p className="text-xs uppercase tracking-[0.16em] text-primary font-bold">
              VIRASAT CLUB
            </p>
            <h1 className="text-2xl sm:text-3xl font-black font-headline-lg uppercase tracking-[-0.02em] text-on-surface">
              SIGN IN
            </h1>
            <p className="text-xs text-on-surface-variant">
              Access your bag, wishlist &amp; orders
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
              <span className="bg-surface-container-lowest px-2 text-muted-foreground">
                or sign in with
              </span>
            </div>
          </div>

          {showContextMessage && (
            <p className="text-center text-xs text-muted-foreground">
              {isExpired
                ? "Your session expired. Sign in again to continue shopping."
                : contextMessage}
            </p>
          )}

          {/* Password / WhatsApp OTP toggle */}
          <div
            role="tablist"
            aria-label="Sign in method"
            className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-surface-container border border-outline-variant/40"
          >
            <button
              type="button"
              role="tab"
              aria-selected={loginMode === "password"}
              onClick={() => switchLoginMode("password")}
              className={`h-10 touch-manipulation rounded-md text-xs font-semibold tracking-wide transition-[color,background-color,box-shadow,transform] duration-150 active:scale-[0.98] ${
                loginMode === "password"
                  ? "bg-primary text-on-primary shadow-sm"
                  : "text-on-surface-variant hover:text-on-surface"
              }`}
            >
              Password
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={loginMode === "otp"}
              onClick={() => switchLoginMode("otp")}
              className={`h-10 touch-manipulation rounded-md text-xs font-semibold tracking-wide transition-[color,background-color,box-shadow,transform] duration-150 active:scale-[0.98] ${
                loginMode === "otp"
                  ? "bg-primary text-on-primary shadow-sm"
                  : "text-on-surface-variant hover:text-on-surface"
              }`}
            >
              WhatsApp OTP
            </button>
          </div>

          {loginMode === "password" ? (
            <form key="password-login-form" onSubmit={handleSubmit(onSubmit)} className="space-y-4">
              {apiError && (
                <div className="p-3 text-sm bg-red-50 text-red-500 border border-red-200 rounded-md space-y-2">
                  <p>{apiError}</p>
                  {passwordNotSetPrompt && (
                    <button
                      type="button"
                      onClick={() => switchLoginMode("otp")}
                      className="text-xs font-mono uppercase tracking-wider font-bold text-primary underline underline-offset-4 hover:text-primary/80"
                    >
                      Switch to WhatsApp OTP →
                    </button>
                  )}
                </div>
              )}

              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="customer-identifier">
                  Email or Mobile Number
                </label>
                <input
                  id="customer-identifier"
                  type="text"
                  autoComplete="username"
                  placeholder="name@example.com or 9876543210"
                  className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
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
                    className="text-xs text-primary underline-offset-4 hover:underline"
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
                    className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pr-10"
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

              <Button type="submit" className="w-full h-11 font-semibold text-sm active:scale-[0.98] transition-[transform,background-color] duration-150" disabled={isLoading}>
                {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                Sign In
              </Button>
            </form>
          ) : (
            <form key="otp-login-form" onSubmit={handleLoginWithOtp} className="space-y-4">
              {apiError && (
                <div className="p-3 text-sm bg-red-50 text-red-500 border border-red-200 rounded-md space-y-2">
                  <p>{apiError}</p>
                  {passwordNotSetPrompt && (
                    <button
                      type="button"
                      onClick={() => switchLoginMode("otp")}
                      className="text-xs font-mono uppercase tracking-wider font-bold text-primary underline underline-offset-4 hover:text-primary/80"
                    >
                      Switch to WhatsApp OTP →
                    </button>
                  )}
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-sm font-medium" htmlFor="otp-phone">
                    Mobile Number
                  </label>
                  {otpSent && (
                    <button
                      type="button"
                      onClick={() => {
                        setOtpSent(false);
                        setOtpCode("");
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
                  id="otp-phone"
                  type="tel"
                  autoComplete="tel"
                  value={otpPhone}
                  onChange={(e) => setOtpPhone(e.target.value)}
                  disabled={otpSent}
                  placeholder="9876543210 or +91 98765 43210"
                  className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
                />
              </div>

              {otpSent && (
                <>
                  <div className="p-3 bg-green-50/80 border border-green-200 rounded-md text-xs text-green-800 flex items-center gap-2">
                    <MessageCircle className="h-4 w-4 shrink-0 text-green-700" />
                    <span>WhatsApp par OTP bheja gaya hai, WhatsApp check karo</span>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-sm font-medium" htmlFor="login-otp-code">
                      6-Digit OTP
                    </label>
                    <input
                      id="login-otp-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ""))}
                      placeholder="123456"
                      className="flex h-12 w-full rounded-md border border-input bg-background px-3.5 py-2 text-center text-xl font-mono tracking-[0.3em] sm:tracking-[0.45em] font-bold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      autoFocus
                    />
                  </div>
                </>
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
                  onClick={handleSendOtp}
                  className="w-full h-11 font-semibold text-sm active:scale-[0.98] transition-[transform,background-color] duration-150"
                  disabled={isLoading}
                >
                  {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <MessageCircle className="h-4 w-4 mr-2" />}
                  Send OTP
                </Button>
              ) : (
                <>
                  <Button
                    type="submit"
                    className="w-full h-11 font-semibold text-sm active:scale-[0.98] transition-[transform,background-color] duration-150"
                    disabled={isLoading || otpCode.length < 6}
                  >
                    {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                    Verify &amp; Sign In
                  </Button>
                  <div className="flex items-center justify-between text-xs pt-1">
                    <span className="text-muted-foreground">Didn&apos;t receive it?</span>
                    <button
                      type="button"
                      onClick={handleSendOtp}
                      disabled={resendCooldown > 0 || isLoading}
                      className="font-medium text-primary hover:underline disabled:text-muted-foreground disabled:no-underline flex items-center gap-1 tabular-nums"
                    >
                      <RotateCw className="h-3 w-3" />
                      {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : "Resend OTP"}
                    </button>
                  </div>
                </>
              )}
            </form>
          )}

          <div className="mt-4 text-center text-sm text-muted-foreground">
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
